-- Phase 3: Period optimistic concurrency + atomic period save + site setup revision.
-- ADDITIVE ONLY. Does not drop tables/columns/RPCs. Does not rewrite historical amounts.
--
-- New:
--   finance.period_entries.revision
--   finance.sites.setup_revision
--   finance.period_save_requests (idempotency)
--   finance.save_period_entry_atomic(...)
--   finance.apply_site_structure_diff(...)
--
-- Preserved:
--   finance.replace_period_entry_lines (unchanged, still granted)
--   finance.replace_site_structure (unchanged for new-site path)

-- ---------------------------------------------------------------------------
-- 1. Revision columns (existing rows default to 1)
-- ---------------------------------------------------------------------------
ALTER TABLE finance.period_entries
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;

ALTER TABLE finance.sites
  ADD COLUMN IF NOT EXISTS setup_revision bigint NOT NULL DEFAULT 1;

COMMENT ON COLUMN finance.period_entries.revision IS
  'Optimistic concurrency token for period figure saves. Incremented only on successful atomic commit.';
COMMENT ON COLUMN finance.sites.setup_revision IS
  'Optimistic concurrency token for Site Setup structure changes. Incremented on successful apply_site_structure_diff.';

CREATE INDEX IF NOT EXISTS idx_finance_period_entries_site_period_rev
  ON finance.period_entries (site_id, period_key, revision);

-- ---------------------------------------------------------------------------
-- 2. Idempotency ledger for period commits
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS finance.period_save_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id text NOT NULL,
  user_id uuid NOT NULL,
  site_id uuid NOT NULL REFERENCES finance.sites(id) ON DELETE CASCADE,
  period_key text NOT NULL,
  period_entry_id uuid REFERENCES finance.period_entries(id) ON DELETE SET NULL,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_finance_period_save_requests_site_period
  ON finance.period_save_requests (site_id, period_key, created_at DESC);

ALTER TABLE finance.period_save_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON finance.period_save_requests FROM anon;
GRANT SELECT, INSERT ON finance.period_save_requests TO authenticated;
GRANT ALL ON finance.period_save_requests TO service_role;

DROP POLICY IF EXISTS finance_period_save_requests_admin ON finance.period_save_requests;
CREATE POLICY finance_period_save_requests_admin ON finance.period_save_requests
  FOR ALL TO authenticated
  USING (finance.current_user_has_finance_admin())
  WITH CHECK (finance.current_user_has_finance_admin());

DROP POLICY IF EXISTS finance_period_save_requests_owner ON finance.period_save_requests;
CREATE POLICY finance_period_save_requests_owner ON finance.period_save_requests
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS finance_period_save_requests_insert_own ON finance.period_save_requests;
CREATE POLICY finance_period_save_requests_insert_own ON finance.period_save_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND finance.current_user_can_access_site(site_id)
  );

COMMENT ON TABLE finance.period_save_requests IS
  'Idempotency keys for finance.save_period_entry_atomic. Replay returns the stored result.';

-- ---------------------------------------------------------------------------
-- 3. Atomic period save (single transaction)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION finance.save_period_entry_atomic(
  p_site_id uuid,
  p_period_key text,
  p_notes text,
  p_status text DEFAULT 'submitted',
  p_expected_revision bigint DEFAULT 0,
  p_request_id text DEFAULT NULL,
  p_revenue_rows jsonb DEFAULT '[]'::jsonb,
  p_expense_rows jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = finance, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_pe finance.period_entries%ROWTYPE;
  v_exists boolean := false;
  v_expected bigint := COALESCE(p_expected_revision, 0);
  v_status text := COALESCE(NULLIF(trim(p_status), ''), 'submitted');
  v_line_count integer;
  v_prior finance.period_save_requests%ROWTYPE;
  v_result jsonb;
BEGIN
  IF p_site_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MISSING_SITE', 'message', 'site_id is required');
  END IF;
  IF p_period_key IS NULL OR length(trim(p_period_key)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MISSING_PERIOD', 'message', 'period_key is required');
  END IF;
  IF v_status NOT IN ('draft', 'submitted', 'approved') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_DATA', 'message', 'invalid period status');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM finance.sites s WHERE s.id = p_site_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MISSING_SITE', 'message', 'site not found');
  END IF;
  IF NOT finance.current_user_can_access_site(p_site_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERMISSION_DENIED', 'message', 'no access to this site');
  END IF;

  -- Idempotent replay (same user + request_id)
  IF p_request_id IS NOT NULL AND length(trim(p_request_id)) > 0 AND v_uid IS NOT NULL THEN
    SELECT * INTO v_prior
    FROM finance.period_save_requests
    WHERE user_id = v_uid AND request_id = trim(p_request_id);
    IF FOUND THEN
      RETURN COALESCE(v_prior.result, '{}'::jsonb)
        || jsonb_build_object('idempotent_replay', true, 'ok', true);
    END IF;
  END IF;

  -- Lock existing period row (if any)
  SELECT * INTO v_pe
  FROM finance.period_entries
  WHERE site_id = p_site_id AND period_key = p_period_key
  FOR UPDATE;

  v_exists := FOUND;

  IF v_exists THEN
    IF v_pe.revision IS DISTINCT FROM v_expected THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'REVISION_CONFLICT',
        'message', 'This period was updated elsewhere. Reload and resolve before saving.',
        'period_entry_id', v_pe.id,
        'expected_revision', v_expected,
        'current_revision', v_pe.revision,
        'server', jsonb_build_object(
          'id', v_pe.id,
          'site_id', v_pe.site_id,
          'period_key', v_pe.period_key,
          'notes', v_pe.notes,
          'status', v_pe.status,
          'revision', v_pe.revision,
          'updated_at', v_pe.updated_at
        )
      );
    END IF;

    UPDATE finance.period_entries
    SET
      notes = p_notes,
      status = v_status,
      revision = v_pe.revision + 1,
      updated_at = now(),
      updated_by = v_uid
    WHERE id = v_pe.id
    RETURNING * INTO v_pe;
  ELSE
    -- Creating a new period requires expected_revision = 0
    IF v_expected IS DISTINCT FROM 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'REVISION_CONFLICT',
        'message', 'Period was created by another session. Reload before saving.',
        'expected_revision', v_expected,
        'current_revision', 0
      );
    END IF;

    BEGIN
      INSERT INTO finance.period_entries (
        site_id, period_key, status, notes, revision, created_by, updated_by
      ) VALUES (
        p_site_id, p_period_key, v_status, p_notes, 1, v_uid, v_uid
      )
      RETURNING * INTO v_pe;
    EXCEPTION
      WHEN unique_violation THEN
        -- Concurrent create: treat as conflict
        SELECT * INTO v_pe
        FROM finance.period_entries
        WHERE site_id = p_site_id AND period_key = p_period_key;
        RETURN jsonb_build_object(
          'ok', false,
          'code', 'REVISION_CONFLICT',
          'message', 'Period was created concurrently. Reload before saving.',
          'period_entry_id', v_pe.id,
          'expected_revision', v_expected,
          'current_revision', v_pe.revision,
          'server', jsonb_build_object(
            'id', v_pe.id,
            'revision', v_pe.revision,
            'notes', v_pe.notes,
            'status', v_pe.status
          )
        );
    END;
  END IF;

  -- Replace lines in the SAME transaction. Do not catch failures into a RETURN:
  -- a caught exception after UPDATE would leave notes committed without lines.
  -- Any exception here aborts the whole RPC transaction (all-or-nothing).
  v_line_count := finance.replace_period_entry_lines(
    v_pe.id,
    COALESCE(p_revenue_rows, '[]'::jsonb),
    COALESCE(p_expense_rows, '[]'::jsonb)
  );

  -- Re-read after line replace (revision already bumped on header update/insert)
  SELECT * INTO v_pe FROM finance.period_entries WHERE id = v_pe.id;

  v_result := jsonb_build_object(
    'ok', true,
    'code', 'OK',
    'period_entry_id', v_pe.id,
    'revision', v_pe.revision,
    'line_count', v_line_count,
    'idempotent_replay', false,
    'site_id', v_pe.site_id,
    'period_key', v_pe.period_key,
    'status', v_pe.status,
    'notes', v_pe.notes
  );

  IF p_request_id IS NOT NULL AND length(trim(p_request_id)) > 0 AND v_uid IS NOT NULL THEN
    INSERT INTO finance.period_save_requests (
      request_id, user_id, site_id, period_key, period_entry_id, result
    ) VALUES (
      trim(p_request_id), v_uid, p_site_id, p_period_key, v_pe.id, v_result
    )
    ON CONFLICT (user_id, request_id) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb) IS
  'Atomic period figure save with revision check and optional idempotency key. Returns jsonb {ok, code, revision, ...}.';

GRANT EXECUTE ON FUNCTION finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Site structure diff with setup_revision (no full replace)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION finance.apply_site_structure_diff(
  p_site_id uuid,
  p_expected_setup_revision bigint,
  p_remove_child_ids uuid[] DEFAULT NULL,
  p_upsert_rows jsonb DEFAULT '[]'::jsonb,
  p_block_remove_with_history boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = finance, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_site finance.sites%ROWTYPE;
  v_expected bigint := COALESCE(p_expected_setup_revision, 0);
  v_remove uuid[] := COALESCE(p_remove_child_ids, ARRAY[]::uuid[]);
  v_blocked uuid[] := ARRAY[]::uuid[];
  v_child uuid;
  v_upserted integer := 0;
  v_removed integer := 0;
  v_elem jsonb;
BEGIN
  IF p_site_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MISSING_SITE', 'message', 'site_id is required');
  END IF;

  SELECT * INTO v_site
  FROM finance.sites
  WHERE id = p_site_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MISSING_SITE', 'message', 'site not found');
  END IF;

  IF NOT finance.current_user_can_access_site(p_site_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERMISSION_DENIED', 'message', 'no access to this site');
  END IF;

  IF COALESCE(v_site.setup_revision, 1) IS DISTINCT FROM v_expected THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'REVISION_CONFLICT',
      'message', 'Site configuration was updated elsewhere. Reload Site Setup before saving.',
      'expected_revision', v_expected,
      'current_revision', v_site.setup_revision
    );
  END IF;

  -- Dependency check: block removing components that still have historical expense lines for this site
  IF p_block_remove_with_history AND array_length(v_remove, 1) IS NOT NULL THEN
    FOREACH v_child IN ARRAY v_remove LOOP
      IF EXISTS (
        SELECT 1
        FROM finance.expense_entry_lines eel
        JOIN finance.period_entries pe ON pe.id = eel.period_entry_id
        WHERE pe.site_id = p_site_id
          AND eel.child_head_id = v_child
      ) THEN
        v_blocked := array_append(v_blocked, v_child);
      END IF;
    END LOOP;
    IF array_length(v_blocked, 1) IS NOT NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'DEPENDENCY_VIOLATION',
        'message', 'Cannot remove cost lines that still have historical figures for this site.',
        'blocked_child_ids', to_jsonb(v_blocked),
        'expected_revision', v_expected,
        'current_revision', v_site.setup_revision
      );
    END IF;
  END IF;

  IF array_length(v_remove, 1) IS NOT NULL THEN
    DELETE FROM finance.site_expense_structure
    WHERE site_id = p_site_id
      AND child_head_id = ANY (v_remove);
    GET DIAGNOSTICS v_removed = ROW_COUNT;
  END IF;

  FOR v_elem IN
    SELECT value FROM jsonb_array_elements(COALESCE(p_upsert_rows, '[]'::jsonb))
  LOOP
    IF (v_elem->>'child_head_id') IS NULL OR (v_elem->>'parent_head_id') IS NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'INVALID_DATA',
        'message', 'structure upsert rows require parent_head_id and child_head_id'
      );
    END IF;
    INSERT INTO finance.site_expense_structure (
      site_id, parent_head_id, child_head_id, sort_order
    ) VALUES (
      p_site_id,
      (v_elem->>'parent_head_id')::uuid,
      (v_elem->>'child_head_id')::uuid,
      COALESCE((v_elem->>'sort_order')::integer, 0)
    )
    ON CONFLICT (site_id, child_head_id) DO UPDATE
      SET
        parent_head_id = EXCLUDED.parent_head_id,
        sort_order = EXCLUDED.sort_order;
    v_upserted := v_upserted + 1;
  END LOOP;

  UPDATE finance.sites
  SET
    setup_revision = COALESCE(setup_revision, 1) + 1,
    updated_at = now(),
    updated_by = v_uid
  WHERE id = p_site_id
  RETURNING * INTO v_site;

  RETURN jsonb_build_object(
    'ok', true,
    'code', 'OK',
    'site_id', p_site_id,
    'setup_revision', v_site.setup_revision,
    'removed', v_removed,
    'upserted', v_upserted
  );
  -- No broad EXCEPTION→RETURN: mid-flight failures must roll back removes/upserts.
END;
$$;

COMMENT ON FUNCTION finance.apply_site_structure_diff(uuid, bigint, uuid[], jsonb, boolean) IS
  'Row-level site structure apply with setup_revision OCC. Never full-replaces existing structure.';

GRANT EXECUTE ON FUNCTION finance.apply_site_structure_diff(uuid, bigint, uuid[], jsonb, boolean)
  TO authenticated, service_role;
