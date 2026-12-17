-- ============================================
-- MIGRATION 026: MANAGER FALLBACK + PICKING WHO GETS NEW LEADS
-- Safe to run more than once. Run after 025_roles.sql.
--
-- 1. A setter's lead moved into a closer stage (Qualified, Proposal, Won)
--    with no closer in the rotation now goes to the next manager in turn
--    (the owner counts as a manager), instead of waiting unassigned.
--    Only that handoff changes: other empty rotations still leave a lead
--    unassigned.
-- 2. pick_assignees(): for an import or Find leads, a manager can choose
--    who gets the batch (one person, or several taking turns) instead of
--    the setter rotation.
-- See OUTREACH_PLAN.md "Roles".
-- ============================================

-- ============================================
-- STEP 1: 'manager' in the rotation includes the owner
-- ============================================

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
  WHERE (role = p_role OR (p_role = 'manager' AND role = 'owner')) AND active
  ORDER BY assign_seq, user_id
  LIMIT 1
  FOR UPDATE;

  IF v_user IS NOT NULL THEN
    UPDATE team_members SET assign_seq = nextval('team_assign_seq') WHERE user_id = v_user;
  END IF;
  RETURN v_user;
END;
$$;

REVOKE ALL ON FUNCTION next_assignee(TEXT) FROM PUBLIC, anon, authenticated;

-- ============================================
-- STEP 2: THE HANDOFF FALLS BACK TO A MANAGER
-- Same as 025 except the marked lines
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
      -- 026: no closer in the rotation, so a manager sorts it out
      IF NEW.assigned_to IS NULL AND v_owner_role = 'setter' THEN
        NEW.assigned_to := next_assignee('manager');
      END IF;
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

-- ============================================
-- STEP 3: PICKING WHO GETS A BATCH
-- Returns p_count ids from p_user_ids, taking turns by assign_seq (the
-- same counter as the rotation, so turns carry on between calls: Software
-- users adds one lead per call). "In rotation" is ignored: the manager
-- picked these people by hand.
-- ============================================

CREATE OR REPLACE FUNCTION pick_assignees(p_user_ids UUID[], p_count INT)
RETURNS UUID[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ids UUID[];
  v_user UUID;
  v_result UUID[] := ARRAY[]::UUID[];
BEGIN
  IF NOT (is_manager() OR coalesce(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  IF p_count IS NULL OR p_count < 0 OR p_count > 5000 THEN
    RAISE EXCEPTION 'Count must be between 0 and 5000' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(DISTINCT u.uid) INTO v_ids FROM unnest(p_user_ids) AS u(uid) WHERE u.uid IS NOT NULL;
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'Pick at least one person' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(v_ids) AS u(uid)
    WHERE NOT EXISTS (SELECT 1 FROM team_members t WHERE t.user_id = u.uid)
  ) THEN
    RAISE EXCEPTION 'That person isn''t on the team' USING ERRCODE = '22023';
  END IF;

  -- Lock them, so two imports at once still take turns
  PERFORM 1 FROM team_members WHERE user_id = ANY(v_ids) FOR UPDATE;

  FOR i IN 1..p_count LOOP
    SELECT user_id INTO v_user
    FROM team_members
    WHERE user_id = ANY(v_ids)
    ORDER BY assign_seq, user_id
    LIMIT 1;

    UPDATE team_members SET assign_seq = nextval('team_assign_seq') WHERE user_id = v_user;
    v_result := v_result || v_user;
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION pick_assignees(UUID[], INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pick_assignees(UUID[], INT) TO authenticated, service_role;

-- Make the API pick up the new function
NOTIFY pgrst, 'reload schema';
