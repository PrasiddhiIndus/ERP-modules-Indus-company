-- Finance → P&L (Site Ledger) — Phase 3: atomic saves + revision-based concurrency control (OCC).
--
-- Fixes (audit 2026-11-30):
--   * Monthly figures were saved with two separate calls (period_entries upsert, then
--     replace_period_entry_lines = delete every line + insert this browser's copy) with no revision
--     check. Two users / browsers / tabs on the same site-month silently overwrote each other.
--   * Site Setup (structure, spreads, budgets, site details) was many separate writes with no
--     revision check; a mid-sequence failure left a partial setup.
--   * Figure lines had no history, so an overwrite could not be reconstructed.
--   * Deleting a cost head from the library deleted its figures, budgets and spreads on EVERY site.
--
-- This migration is ADDITIVE ONLY:
--   * new columns use constant defaults (no table rewrite, existing values untouched);
--   * no existing amount, line, note or setup row is modified or deleted;
--   * the legacy RPCs keep working, and every legacy write now bumps the revision, so a client
--     on the new atomic path detects writes made by an old browser tab instead of losing them.
-- Legacy write paths are retired separately by 20261130141000_finance_pl_retire_legacy_writes.sql,
-- applied only after the new frontend (atomic flags ON) is live.
--
-- Objects:
--   period_entries.revision, sites.setup_revision          revision counters (start at 1)
--   finance.period_save_requests                          idempotent retries (request_id)
--   finance.period_entry_snapshots                        full per-revision snapshots (recovery)
--   finance.figure_change_history                         row-level before/after for figure + budget lines
--   finance.save_period_entry_atomic(...)                  header + lines in ONE transaction, OCC
--   budget_versions.revision                              per-budget-version OCC counter
--   finance.apply_site_setup_batch(...)                    every changed site's setup in ONE transaction, OCC
--   finance.delete_site_atomic(...)                        revision-checked, confirmed site delete (admin)
--   finance.restore_period_entry_snapshot(...)             restore a period to an earlier snapshot (admin)
--   finance.retire_expense_child_head(...)                 safe head removal (never deletes figures)
--   finance.purge_period_save_requests(...)                housekeeping for the idempotency table
--
-- Re-applying after a rollback: every revision counter is advanced once and every month is
-- snapshotted again, so a browser that loaded data while the triggers were off can never pass OCC
-- with a stale revision. Only counters move; no amount, note or setup value changes.
-- The rollback writes finance.pl_occ_state.rolled_back_at; this migration reads it (a database
-- row, not a session setting, so pooled connections or a re-run without rollback do not matter).


-- 0. Prerequisite ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('finance.ledger_change_history') IS NULL THEN
    RAISE EXCEPTION
      'Apply 20261123150000_finance_site_ledger_change_history_guard.sql before this migration.';
  END IF;
END
$$;

-- 0b. Install marker (read by section 14 on a re-apply after rollback) ---------------------
CREATE TABLE IF NOT EXISTS finance.pl_occ_state (
  id             smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  installed_at   timestamptz,
  rolled_back_at timestamptz
);
REVOKE ALL ON finance.pl_occ_state FROM anon, authenticated;
ALTER TABLE finance.pl_occ_state ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE finance.pl_occ_state IS
  'P&L concurrency install marker. rolled_back_at is set by the rollback script; re-applying the '
  'migration then advances every revision counter once.';

-- 1. Revision columns ------------------------------------------------------------------------
ALTER TABLE finance.period_entries
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;
ALTER TABLE finance.sites
  ADD COLUMN IF NOT EXISTS setup_revision bigint NOT NULL DEFAULT 1;
ALTER TABLE finance.budget_versions
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'period_entries_revision_positive') THEN
    ALTER TABLE finance.period_entries
      ADD CONSTRAINT period_entries_revision_positive CHECK (revision >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sites_setup_revision_positive') THEN
    ALTER TABLE finance.sites
      ADD CONSTRAINT sites_setup_revision_positive CHECK (setup_revision >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_versions_revision_positive') THEN
    ALTER TABLE finance.budget_versions
      ADD CONSTRAINT budget_versions_revision_positive CHECK (revision >= 1);
  END IF;
END
$$;

COMMENT ON COLUMN finance.period_entries.revision IS
  'OCC counter for this site-month (header + revenue/expense lines). Bumped by every write; '
  'save_period_entry_atomic rejects a save whose expected revision is not the current one.';
COMMENT ON COLUMN finance.sites.setup_revision IS
  'OCC counter for this site''s setup (details, structure, spreads, budgets). Bumped by every write.';

-- 2. Transaction-local markers ---------------------------------------------------------------
-- The atomic RPCs set finance.atomic_save = on (transaction-local) and manage the revision
-- themselves; every other writer gets its revision bumped by the triggers below.
CREATE OR REPLACE FUNCTION finance._in_atomic_save()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$ SELECT coalesce(current_setting('finance.atomic_save', true), '') = 'on' $$;

CREATE OR REPLACE FUNCTION finance._current_request_id()
RETURNS text
LANGUAGE sql
STABLE
AS $$ SELECT nullif(current_setting('finance.request_id', true), '') $$;

-- Notes JSON without the client audit stamp (used to detect "same content" retries).
CREATE OR REPLACE FUNCTION finance._notes_core(p_notes text)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_notes IS NULL OR btrim(p_notes) = '' THEN
    RETURN '{}'::jsonb;
  END IF;
  BEGIN
    RETURN (p_notes::jsonb) - 'audit';
  EXCEPTION WHEN others THEN
    RETURN jsonb_build_object('_text', p_notes);
  END;
END;
$$;

-- 3. Revision triggers -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION finance.period_entries_revision_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Inline check: this trigger runs as the writing user, who cannot call internal helpers.
  IF coalesce(current_setting('finance.atomic_save', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.revision := 1;
    RETURN NEW;
  END IF;
  -- Nested call (a line changed) or a real header change → exactly one bump.
  -- A client can never set the revision itself.
  IF pg_trigger_depth() > 1
     OR (to_jsonb(NEW) - 'updated_at' - 'revision') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'revision') THEN
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_period_entries_revision ON finance.period_entries;
CREATE TRIGGER trg_period_entries_revision
  BEFORE INSERT OR UPDATE ON finance.period_entries
  FOR EACH ROW EXECUTE FUNCTION finance.period_entries_revision_guard();

CREATE OR REPLACE FUNCTION finance.period_lines_touch_parent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance
AS $$
BEGIN
  IF finance._in_atomic_save() THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE finance.period_entries SET revision = revision WHERE id = NEW.period_entry_id;
  END IF;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.period_entry_id IS DISTINCT FROM NEW.period_entry_id) THEN
    UPDATE finance.period_entries SET revision = revision WHERE id = OLD.period_entry_id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_revenue_entry_lines_revision ON finance.revenue_entry_lines;
CREATE TRIGGER trg_revenue_entry_lines_revision
  AFTER INSERT OR UPDATE OR DELETE ON finance.revenue_entry_lines
  FOR EACH ROW EXECUTE FUNCTION finance.period_lines_touch_parent();
DROP TRIGGER IF EXISTS trg_expense_entry_lines_revision ON finance.expense_entry_lines;
CREATE TRIGGER trg_expense_entry_lines_revision
  AFTER INSERT OR UPDATE OR DELETE ON finance.expense_entry_lines
  FOR EACH ROW EXECUTE FUNCTION finance.period_lines_touch_parent();

CREATE OR REPLACE FUNCTION finance.sites_setup_revision_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Inline check: this trigger runs as the writing user, who cannot call internal helpers.
  IF coalesce(current_setting('finance.atomic_save', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.setup_revision := 1;
    RETURN NEW;
  END IF;
  IF pg_trigger_depth() > 1
     OR (to_jsonb(NEW) - 'updated_at' - 'setup_revision') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'setup_revision') THEN
    NEW.setup_revision := OLD.setup_revision + 1;
  ELSE
    NEW.setup_revision := OLD.setup_revision;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sites_setup_revision ON finance.sites;
CREATE TRIGGER trg_sites_setup_revision
  BEFORE INSERT OR UPDATE ON finance.sites
  FOR EACH ROW EXECUTE FUNCTION finance.sites_setup_revision_guard();

CREATE OR REPLACE FUNCTION finance.budget_versions_revision_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Inline check: this trigger runs as the writing user, who cannot call internal helpers.
  IF coalesce(current_setting('finance.atomic_save', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.revision := 1;
    RETURN NEW;
  END IF;
  IF pg_trigger_depth() > 1
     OR (to_jsonb(NEW) - 'updated_at' - 'revision') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'revision') THEN
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_budget_versions_revision ON finance.budget_versions;
CREATE TRIGGER trg_budget_versions_revision
  BEFORE INSERT OR UPDATE ON finance.budget_versions
  FOR EACH ROW EXECUTE FUNCTION finance.budget_versions_revision_guard();

CREATE OR REPLACE FUNCTION finance.setup_rows_touch_site()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance
AS $$
DECLARE
  v_new uuid;
  v_old uuid;
BEGIN
  IF finance._in_atomic_save() THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME IN ('budget_revenue_lines', 'budget_expense_lines') THEN
    IF TG_OP <> 'DELETE' THEN
      SELECT site_id INTO v_new FROM finance.budget_versions WHERE id = NEW.budget_version_id;
      UPDATE finance.budget_versions SET revision = revision WHERE id = NEW.budget_version_id;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT site_id INTO v_old FROM finance.budget_versions WHERE id = OLD.budget_version_id;
      IF TG_OP = 'DELETE' OR OLD.budget_version_id IS DISTINCT FROM NEW.budget_version_id THEN
        UPDATE finance.budget_versions SET revision = revision WHERE id = OLD.budget_version_id;
      END IF;
    END IF;
  ELSE
    IF TG_OP <> 'DELETE' THEN v_new := NEW.site_id; END IF;
    IF TG_OP <> 'INSERT' THEN v_old := OLD.site_id; END IF;
  END IF;
  IF v_new IS NOT NULL THEN
    UPDATE finance.sites SET setup_revision = setup_revision WHERE id = v_new;
  END IF;
  IF v_old IS NOT NULL AND v_old IS DISTINCT FROM v_new THEN
    UPDATE finance.sites SET setup_revision = setup_revision WHERE id = v_old;
  END IF;
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'site_expense_structure', 'cost_allocations', 'budget_versions',
    'budget_revenue_lines', 'budget_expense_lines'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_setup_revision ON finance.%I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%s_setup_revision AFTER INSERT OR UPDATE OR DELETE ON finance.%I
         FOR EACH ROW EXECUTE FUNCTION finance.setup_rows_touch_site()',
      tbl, tbl
    );
  END LOOP;
END
$$;

-- Setup history must not record a revision-counter bump as a "change".
CREATE OR REPLACE FUNCTION finance.ledger_change_history_capture()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public, auth
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_email text;
  v_old   jsonb;
  v_new   jsonb;
  v_row   jsonb;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := to_jsonb(NEW); END IF;

  IF TG_OP = 'UPDATE'
     AND (v_old - 'updated_at' - 'setup_revision' - 'revision')
       = (v_new - 'updated_at' - 'setup_revision' - 'revision') THEN
    RETURN NULL;
  END IF;

  IF v_uid IS NOT NULL THEN
    v_email := nullif(auth.jwt() ->> 'email', '');
  END IF;
  v_row := coalesce(v_new, v_old);

  INSERT INTO finance.ledger_change_history (
    table_name, operation, row_id, site_id,
    actor_user_id, actor_email, actor_kind, old_row, new_row
  ) VALUES (
    TG_TABLE_NAME,
    TG_OP,
    nullif(v_row ->> 'id', '')::uuid,
    CASE
      WHEN TG_TABLE_NAME = 'sites' THEN nullif(v_row ->> 'id', '')::uuid
      ELSE nullif(v_row ->> 'site_id', '')::uuid
    END,
    v_uid,
    v_email,
    CASE WHEN v_uid IS NULL THEN 'system' ELSE 'user' END,
    v_old,
    v_new
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION finance.ledger_change_history_capture() FROM public, anon, authenticated;

-- 4. Figure + budget line history (every writer, including service role and cascades) --------
CREATE TABLE IF NOT EXISTS finance.figure_change_history (
  id                bigserial   PRIMARY KEY,
  changed_at        timestamptz NOT NULL DEFAULT now(),
  txid              bigint      NOT NULL DEFAULT txid_current(),
  table_name        text        NOT NULL,
  operation         text        NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  row_id            uuid,
  site_id           uuid,
  period_entry_id   uuid,
  period_key        text,
  budget_version_id uuid,
  head_id           uuid,
  old_amount        numeric(18, 2),
  new_amount        numeric(18, 2),
  request_id        text,
  actor_user_id     uuid,
  actor_email       text,
  actor_kind        text        NOT NULL DEFAULT 'user' CHECK (actor_kind IN ('user', 'system')),
  old_row           jsonb,
  new_row           jsonb
);

CREATE INDEX IF NOT EXISTS idx_figure_change_history_period
  ON finance.figure_change_history (period_entry_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_figure_change_history_site_time
  ON finance.figure_change_history (site_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_figure_change_history_request
  ON finance.figure_change_history (request_id) WHERE request_id IS NOT NULL;

COMMENT ON TABLE finance.figure_change_history IS
  'Append-only before/after history of P&L figure and budget rows (period_entries, revenue/expense '
  'entry lines, budget lines). Written only by triggers; actor comes from the request JWT.';

-- Cascades delete the parent row before its lines, so the line trigger can no longer look it up.
-- Remember each deleted parent for the rest of the transaction.
CREATE OR REPLACE FUNCTION finance.remember_deleted_parent()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'period_entries' THEN
    PERFORM set_config('finance.pe_' || replace(OLD.id::text, '-', ''),
                       OLD.site_id::text || '|' || OLD.period_key, true);
  ELSE
    PERFORM set_config('finance.bv_' || replace(OLD.id::text, '-', ''), OLD.site_id::text, true);
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_period_entries_remember ON finance.period_entries;
CREATE TRIGGER trg_period_entries_remember
  BEFORE DELETE ON finance.period_entries
  FOR EACH ROW EXECUTE FUNCTION finance.remember_deleted_parent();
DROP TRIGGER IF EXISTS trg_budget_versions_remember ON finance.budget_versions;
CREATE TRIGGER trg_budget_versions_remember
  BEFORE DELETE ON finance.budget_versions
  FOR EACH ROW EXECUTE FUNCTION finance.remember_deleted_parent();

CREATE OR REPLACE FUNCTION finance.figure_change_history_capture()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public, auth
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_email text;
  v_old   jsonb;
  v_new   jsonb;
  v_row   jsonb;
  v_pe    uuid;
  v_bv    uuid;
  v_site  uuid;
  v_pkey  text;
  v_head  uuid;
  v_mem   text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := to_jsonb(NEW); END IF;
  IF TG_OP = 'UPDATE'
     AND (v_old - 'updated_at' - 'revision') = (v_new - 'updated_at' - 'revision') THEN
    RETURN NULL;
  END IF;
  v_row := coalesce(v_new, v_old);

  IF TG_TABLE_NAME = 'period_entries' THEN
    v_pe := nullif(v_row ->> 'id', '')::uuid;
    v_site := nullif(v_row ->> 'site_id', '')::uuid;
    v_pkey := v_row ->> 'period_key';
  ELSIF TG_TABLE_NAME IN ('revenue_entry_lines', 'expense_entry_lines') THEN
    v_pe := nullif(v_row ->> 'period_entry_id', '')::uuid;
    SELECT pe.site_id, pe.period_key INTO v_site, v_pkey FROM finance.period_entries pe WHERE pe.id = v_pe;
    IF v_site IS NULL AND v_pe IS NOT NULL THEN
      v_mem := nullif(current_setting('finance.pe_' || replace(v_pe::text, '-', ''), true), '');
      IF v_mem IS NOT NULL THEN
        v_site := split_part(v_mem, '|', 1)::uuid;
        v_pkey := split_part(v_mem, '|', 2);
      END IF;
    END IF;
  ELSE
    v_bv := nullif(v_row ->> 'budget_version_id', '')::uuid;
    SELECT bv.site_id INTO v_site FROM finance.budget_versions bv WHERE bv.id = v_bv;
    IF v_site IS NULL AND v_bv IS NOT NULL THEN
      v_site := nullif(current_setting('finance.bv_' || replace(v_bv::text, '-', ''), true), '')::uuid;
    END IF;
  END IF;
  v_head := coalesce(nullif(v_row ->> 'revenue_head_id', ''), nullif(v_row ->> 'child_head_id', ''))::uuid;

  IF v_uid IS NOT NULL THEN
    v_email := nullif(auth.jwt() ->> 'email', '');
  END IF;

  INSERT INTO finance.figure_change_history (
    table_name, operation, row_id, site_id, period_entry_id, period_key, budget_version_id, head_id,
    old_amount, new_amount, request_id, actor_user_id, actor_email, actor_kind, old_row, new_row
  ) VALUES (
    TG_TABLE_NAME, TG_OP, nullif(v_row ->> 'id', '')::uuid, v_site, v_pe, v_pkey, v_bv, v_head,
    nullif(v_old ->> 'amount', '')::numeric, nullif(v_new ->> 'amount', '')::numeric,
    finance._current_request_id(), v_uid, v_email,
    CASE WHEN v_uid IS NULL THEN 'system' ELSE 'user' END,
    v_old, v_new
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION finance.figure_change_history_capture() FROM public, anon, authenticated;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'period_entries', 'revenue_entry_lines', 'expense_entry_lines',
    'budget_revenue_lines', 'budget_expense_lines'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS figure_change_history ON finance.%I', tbl);
    EXECUTE format(
      'CREATE TRIGGER figure_change_history AFTER INSERT OR UPDATE OR DELETE ON finance.%I
         FOR EACH ROW EXECUTE FUNCTION finance.figure_change_history_capture()',
      tbl
    );
  END LOOP;
END
$$;

-- 5. Per-revision snapshots (recovery) -------------------------------------------------------
CREATE TABLE IF NOT EXISTS finance.period_entry_snapshots (
  id              bigserial   PRIMARY KEY,
  created_at      timestamptz NOT NULL DEFAULT now(),
  period_entry_id uuid        NOT NULL,
  site_id         uuid        NOT NULL,
  period_key      text        NOT NULL,
  revision        bigint      NOT NULL,
  source          text        NOT NULL CHECK (source IN ('baseline', 'save', 'restore')),
  request_id      text,
  status          text,
  notes           text,
  revenue_rows    jsonb       NOT NULL DEFAULT '[]'::jsonb,   -- [{revenue_head_id, amount}]
  expense_rows    jsonb       NOT NULL DEFAULT '[]'::jsonb,   -- [{child_head_id, amount}]
  actor_user_id   uuid,
  actor_email     text,
  UNIQUE (period_entry_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_period_entry_snapshots_site_period
  ON finance.period_entry_snapshots (site_id, period_key, revision DESC);

COMMENT ON TABLE finance.period_entry_snapshots IS
  'Full state of a site-month at a revision. baseline = state before the first atomic save (or at '
  'migration time); save/restore = state written by save_period_entry_atomic / restore. '
  'Rows are never updated or deleted by the application.';

CREATE OR REPLACE FUNCTION finance._period_lines_json(p_period_entry_id uuid, p_kind text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = finance
AS $$
  SELECT CASE p_kind
    WHEN 'revenue' THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('revenue_head_id', l.revenue_head_id, 'amount', l.amount)
                       ORDER BY l.revenue_head_id)
      FROM finance.revenue_entry_lines l WHERE l.period_entry_id = p_period_entry_id), '[]'::jsonb)
    ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object('child_head_id', l.child_head_id, 'amount', l.amount)
                       ORDER BY l.child_head_id)
      FROM finance.expense_entry_lines l WHERE l.period_entry_id = p_period_entry_id), '[]'::jsonb)
  END
$$;

-- Snapshot every existing site-month once, at its current revision (in-database recovery point).
INSERT INTO finance.period_entry_snapshots (
  period_entry_id, site_id, period_key, revision, source, status, notes, revenue_rows, expense_rows
)
SELECT pe.id, pe.site_id, pe.period_key, pe.revision, 'baseline', pe.status, pe.notes,
       finance._period_lines_json(pe.id, 'revenue'), finance._period_lines_json(pe.id, 'expense')
FROM finance.period_entries pe
ON CONFLICT (period_entry_id, revision) DO NOTHING;

-- 6. Idempotency ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS finance.period_save_requests (
  request_id    text        PRIMARY KEY,
  kind          text        NOT NULL CHECK (kind IN ('period', 'setup', 'restore')),
  actor_user_id uuid,
  site_id       uuid,
  period_key    text,
  result        jsonb       NOT NULL,
  payload_hash  text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE finance.period_save_requests ADD COLUMN IF NOT EXISTS payload_hash text;

CREATE INDEX IF NOT EXISTS idx_period_save_requests_created
  ON finance.period_save_requests (created_at);

COMMENT ON TABLE finance.period_save_requests IS
  'Result of each atomic save by request_id, so a retried request returns the original result '
  'instead of writing twice. Purge with finance.purge_period_save_requests().';

-- 7. Helpers -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION finance._result(
  p_ok boolean, p_code text, p_message text, p_extra jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object('ok', p_ok, 'code', p_code, 'message', p_message) || coalesce(p_extra, '{}'::jsonb)
$$;

CREATE OR REPLACE FUNCTION finance._period_server_snapshot(p_period_entry_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = finance
AS $$
  SELECT CASE WHEN pe.id IS NULL THEN NULL ELSE jsonb_build_object(
    'period_entry_id', pe.id,
    'revision', pe.revision,
    'status', pe.status,
    'notes', pe.notes,
    'updated_at', pe.updated_at,
    'updated_by', pe.updated_by,
    'revenue', coalesce((
      SELECT jsonb_agg(jsonb_build_object('revenue_head_id', l.revenue_head_id, 'code', rh.code, 'amount', l.amount))
      FROM finance.revenue_entry_lines l JOIN finance.revenue_heads rh ON rh.id = l.revenue_head_id
      WHERE l.period_entry_id = pe.id), '[]'::jsonb),
    'expense', coalesce((
      SELECT jsonb_agg(jsonb_build_object('child_head_id', l.child_head_id, 'code', ch.code, 'amount', l.amount))
      FROM finance.expense_entry_lines l JOIN finance.expense_child_heads ch ON ch.id = l.child_head_id
      WHERE l.period_entry_id = pe.id), '[]'::jsonb)
  ) END
  FROM (SELECT 1) AS one
  LEFT JOIN finance.period_entries pe ON pe.id = p_period_entry_id
$$;

-- Normalised {head_id: amount} map of a lines payload / of the stored lines (for "same content").
CREATE OR REPLACE FUNCTION finance._lines_map(p_rows jsonb, p_key text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT coalesce(jsonb_object_agg(e ->> p_key, round((e ->> 'amount')::numeric, 2)), '{}'::jsonb)
  FROM jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) e
$$;

-- Validate a lines payload: array, uuid heads that exist, no duplicates, numeric amounts.
CREATE OR REPLACE FUNCTION finance._validate_lines(p_rows jsonb, p_key text, p_head_table text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = finance
AS $$
DECLARE
  v_total    integer;
  v_distinct integer;
  v_missing  integer;
BEGIN
  IF p_rows IS NULL THEN RETURN NULL; END IF;
  IF jsonb_typeof(p_rows) <> 'array' THEN
    RETURN 'The figures could not be read. Reload Site Ledger and try again.';
  END IF;
  -- Every line needs a real number: no missing / NULL / text amounts. JSON numbers can never be
  -- NaN or Infinity, and text such as "NaN" is refused here (never turned into 0).
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e
              WHERE jsonb_typeof(e -> 'amount') IS DISTINCT FROM 'number') THEN
    RETURN 'An amount is missing or is not a valid number. Check the figures and save again.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e
              WHERE abs((e ->> 'amount')::numeric) >= 10000000000000000) THEN
    RETURN 'An amount is too large. Check the figures and save again.';
  END IF;
  BEGIN
    SELECT count(*), count(DISTINCT (e ->> p_key)::uuid)
      INTO v_total, v_distinct
    FROM jsonb_array_elements(p_rows) e;
  EXCEPTION WHEN others THEN
    RETURN 'The figures could not be read. Reload Site Ledger and try again.';
  END;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE nullif(e ->> p_key, '') IS NULL) THEN
    RETURN 'A line is missing its cost or revenue head. Reload Site Ledger and try again.';
  END IF;
  IF v_distinct <> v_total THEN
    RETURN 'The same cost or revenue line appears twice. Reload Site Ledger and try again.';
  END IF;
  EXECUTE format(
    'SELECT count(*) FROM jsonb_array_elements($1) e
       WHERE NOT EXISTS (SELECT 1 FROM finance.%I h WHERE h.id = (e ->> %L)::uuid)',
    p_head_table, p_key
  ) INTO v_missing USING p_rows;
  IF v_missing > 0 THEN
    RETURN format('%s line(s) use a cost or revenue head that no longer exists. Save Site Setup, reload and try again.', v_missing);
  END IF;
  RETURN NULL;
END;
$$;

-- 8. Atomic period save ----------------------------------------------------------------------
DROP FUNCTION IF EXISTS finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb);
CREATE OR REPLACE FUNCTION finance.save_period_entry_atomic(
  p_site_id           uuid,
  p_period_key        text,
  p_notes             text,
  p_status            text,
  p_expected_revision bigint,
  p_request_id        text,
  p_revenue_rows      jsonb,
  p_expense_rows      jsonb,
  p_allow_clear       boolean DEFAULT false   -- true only when the user confirmed clearing figures
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_email    text;
  v_rev      jsonb := p_revenue_rows;
  v_exp      jsonb := p_expense_rows;
  v_clear    text;
  v_status   text;
  v_hash     text;
  v_expected bigint := coalesce(p_expected_revision, 0);
  v_source   text := coalesce(nullif(current_setting('finance.save_source', true), ''), 'save');
  v_pe       finance.period_entries%ROWTYPE;
  v_exists   boolean;
  v_new_rev  bigint;
  v_err      text;
  v_prev     record;
  v_result   jsonb;
  v_count    integer;
BEGIN
  IF p_site_id IS NULL OR coalesce(btrim(p_period_key), '') = '' THEN
    RETURN finance._result(false, 'INVALID_DATA', 'Choose a site and month before saving.');
  END IF;
  -- Both line lists must be sent (an empty list is allowed). A missing list is never read as
  -- "no figures": that would delete every existing line of the month.
  IF v_rev IS NULL OR jsonb_typeof(v_rev) <> 'array' OR v_exp IS NULL OR jsonb_typeof(v_exp) <> 'array' THEN
    RETURN finance._result(false, 'INVALID_DATA',
      'The figures could not be read, so nothing was saved. Reload Site Ledger and try again.');
  END IF;
  -- NULL = keep the month's current status; anything else must be a known status.
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'submitted', 'approved') THEN
    RETURN finance._result(false, 'INVALID_DATA', format('Unknown status "%s".', p_status));
  END IF;
  v_err := coalesce(
    finance._validate_lines(v_rev, 'revenue_head_id', 'revenue_heads'),
    finance._validate_lines(v_exp, 'child_head_id', 'expense_child_heads')
  );
  IF v_err IS NOT NULL THEN
    RETURN finance._result(false, 'INVALID_DATA', v_err);
  END IF;
  -- What this request writes: a retried request id must carry exactly the same site, month and figures.
  v_hash := md5(jsonb_build_object(
    'site', p_site_id, 'period', p_period_key, 'status', p_status,
    'notes', finance._notes_core(p_notes),
    'revenue', finance._lines_map(v_rev, 'revenue_head_id'),
    'expense', finance._lines_map(v_exp, 'child_head_id'))::text);
  IF NOT EXISTS (SELECT 1 FROM finance.sites s WHERE s.id = p_site_id) THEN
    RETURN finance._result(false, 'MISSING_SITE', 'This site is not saved yet. Save Site Setup first.');
  END IF;
  IF NOT finance.current_user_can_access_site(p_site_id) THEN
    RETURN finance._result(false, 'PERMISSION_DENIED', 'You do not have permission to edit this site''s figures.');
  END IF;

  -- Serialise every writer of this site-month (also covers "two users create the month at once").
  PERFORM pg_advisory_xact_lock(hashtextextended('finance.period:' || p_site_id::text || ':' || p_period_key, 0));

  -- Idempotent retry: same request_id → the original result, nothing written again.
  IF p_request_id IS NOT NULL THEN
    SELECT r.result, r.actor_user_id, r.kind, r.site_id, r.period_key, r.payload_hash INTO v_prev
    FROM finance.period_save_requests r WHERE r.request_id = p_request_id;
    IF FOUND THEN
      IF v_prev.actor_user_id IS DISTINCT FROM v_uid OR v_prev.kind NOT IN ('period', 'restore')
         OR v_prev.site_id IS DISTINCT FROM p_site_id OR v_prev.period_key IS DISTINCT FROM p_period_key
         OR v_prev.payload_hash IS DISTINCT FROM v_hash THEN
        RETURN finance._result(false, 'DUPLICATE_REQUEST',
          'This save was already used for different figures. Nothing was written; save again.');
      END IF;
      RETURN v_prev.result || jsonb_build_object('idempotent_replay', true);
    END IF;
  END IF;

  SELECT * INTO v_pe FROM finance.period_entries
  WHERE site_id = p_site_id AND period_key = p_period_key
  FOR UPDATE;
  v_exists := FOUND;
  v_status := coalesce(p_status, CASE WHEN v_exists THEN v_pe.status END, 'submitted');

  -- An approved month may only be reopened (status lowered) by a Finance admin.
  IF v_exists AND v_pe.status = 'approved' AND v_status <> 'approved'
     AND NOT finance.current_user_has_finance_admin() THEN
    RETURN finance._result(false, 'PERMISSION_DENIED',
      'This month is approved. Only a Finance admin can reopen it.');
  END IF;

  IF v_exists AND v_expected <> v_pe.revision THEN
    -- A retry whose first attempt committed but whose response was lost: same content → success.
    IF v_pe.status IS NOT DISTINCT FROM v_status
       AND finance._notes_core(v_pe.notes) = finance._notes_core(p_notes)
       AND finance._lines_map(finance._period_lines_json(v_pe.id, 'revenue'), 'revenue_head_id')
           = finance._lines_map(v_rev, 'revenue_head_id')
       AND finance._lines_map(finance._period_lines_json(v_pe.id, 'expense'), 'child_head_id')
           = finance._lines_map(v_exp, 'child_head_id') THEN
      RETURN finance._result(true, 'OK', 'Already saved', jsonb_build_object(
        'period_entry_id', v_pe.id, 'revision', v_pe.revision, 'current_revision', v_pe.revision,
        'expected_revision', v_expected, 'no_change', true));
    END IF;
    RETURN finance._result(false, 'REVISION_CONFLICT',
      'This month was saved by someone else after you opened it. Nothing was overwritten.',
      jsonb_build_object(
        'period_entry_id', v_pe.id,
        'expected_revision', v_expected,
        'current_revision', v_pe.revision,
        'server', finance._period_server_snapshot(v_pe.id)));
  END IF;
  -- Up to date and nothing changed → no write, no new revision, no history noise.
  IF v_exists AND v_expected = v_pe.revision
     AND v_pe.status IS NOT DISTINCT FROM v_status
     AND finance._notes_core(v_pe.notes) = finance._notes_core(p_notes)
     AND finance._lines_map(finance._period_lines_json(v_pe.id, 'revenue'), 'revenue_head_id')
         = finance._lines_map(v_rev, 'revenue_head_id')
     AND finance._lines_map(finance._period_lines_json(v_pe.id, 'expense'), 'child_head_id')
         = finance._lines_map(v_exp, 'child_head_id') THEN
    RETURN finance._result(true, 'OK', 'No changes', jsonb_build_object(
      'period_entry_id', v_pe.id, 'revision', v_pe.revision, 'current_revision', v_pe.revision,
      'expected_revision', v_expected, 'no_change', true));
  END IF;
  -- Emptying a month must be explicit: all revenue, all costs or all reimbursements going to
  -- nothing is refused unless the user confirmed it (p_allow_clear).
  IF v_exists AND NOT coalesce(p_allow_clear, false) THEN
    IF jsonb_array_length(v_rev) = 0
       AND EXISTS (SELECT 1 FROM finance.revenue_entry_lines l WHERE l.period_entry_id = v_pe.id AND l.amount <> 0) THEN
      v_clear := 'revenue';
    ELSIF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_exp) e WHERE (e ->> 'amount')::numeric <> 0)
       AND EXISTS (SELECT 1 FROM finance.expense_entry_lines l WHERE l.period_entry_id = v_pe.id AND l.amount <> 0) THEN
      v_clear := 'expense';
    ELSIF (CASE WHEN jsonb_typeof(finance._notes_core(v_pe.notes) -> 'reimbursements') = 'array'
                THEN jsonb_array_length(finance._notes_core(v_pe.notes) -> 'reimbursements') ELSE 0 END) > 0
      AND (CASE WHEN jsonb_typeof(finance._notes_core(p_notes) -> 'reimbursements') = 'array'
                THEN jsonb_array_length(finance._notes_core(p_notes) -> 'reimbursements') ELSE 0 END) = 0 THEN
      v_clear := 'reimbursements';
    END IF;
    IF v_clear IS NOT NULL THEN
      RETURN finance._result(false, 'CONFIRM_CLEAR',
        CASE v_clear
          WHEN 'revenue' THEN 'This save would remove all revenue for this month. Confirm to clear it.'
          WHEN 'expense' THEN 'This save would remove all costs for this month. Confirm to clear them.'
          ELSE 'This save would remove all reimbursements for this month. Confirm to clear them.'
        END,
        jsonb_build_object('clears', v_clear, 'current_revision', v_pe.revision));
    END IF;
  END IF;

  IF NOT v_exists AND v_expected <> 0 THEN
    RETURN finance._result(false, 'REVISION_CONFLICT',
      'This month no longer exists in the database (it was removed elsewhere). Nothing was written.',
      jsonb_build_object('expected_revision', v_expected, 'current_revision', 0, 'server', NULL));
  END IF;

  IF v_uid IS NOT NULL THEN
    v_email := nullif(auth.jwt() ->> 'email', '');
  END IF;

  PERFORM set_config('finance.atomic_save', 'on', true);
  PERFORM set_config('finance.request_id', coalesce(p_request_id, ''), true);

  IF v_exists THEN
    -- Recovery point for the state being replaced (if this revision has none yet).
    INSERT INTO finance.period_entry_snapshots (
      period_entry_id, site_id, period_key, revision, source, status, notes, revenue_rows, expense_rows
    ) VALUES (
      v_pe.id, v_pe.site_id, v_pe.period_key, v_pe.revision, 'baseline', v_pe.status, v_pe.notes,
      finance._period_lines_json(v_pe.id, 'revenue'), finance._period_lines_json(v_pe.id, 'expense')
    ) ON CONFLICT (period_entry_id, revision) DO NOTHING;

    v_new_rev := v_pe.revision + 1;
    UPDATE finance.period_entries
       SET notes = p_notes, status = v_status, revision = v_new_rev, updated_by = v_uid
     WHERE id = v_pe.id;
  ELSE
    v_new_rev := 1;
    INSERT INTO finance.period_entries (site_id, period_key, status, notes, revision, created_by, updated_by)
    VALUES (p_site_id, p_period_key, v_status, p_notes, 1, v_uid, v_uid)
    RETURNING * INTO v_pe;
  END IF;

  -- Lines: change only what differs (history then shows exactly the edited heads).
  DELETE FROM finance.revenue_entry_lines l
   WHERE l.period_entry_id = v_pe.id
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_rev) e
                      WHERE (e ->> 'revenue_head_id')::uuid = l.revenue_head_id);
  INSERT INTO finance.revenue_entry_lines (period_entry_id, revenue_head_id, amount)
  SELECT v_pe.id, (e ->> 'revenue_head_id')::uuid, (e ->> 'amount')::numeric
    FROM jsonb_array_elements(v_rev) e
  ON CONFLICT (period_entry_id, revenue_head_id) DO UPDATE
    SET amount = EXCLUDED.amount
    WHERE finance.revenue_entry_lines.amount IS DISTINCT FROM EXCLUDED.amount;

  DELETE FROM finance.expense_entry_lines l
   WHERE l.period_entry_id = v_pe.id
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_exp) e
                      WHERE (e ->> 'child_head_id')::uuid = l.child_head_id);
  INSERT INTO finance.expense_entry_lines (period_entry_id, child_head_id, amount)
  SELECT v_pe.id, (e ->> 'child_head_id')::uuid, (e ->> 'amount')::numeric
    FROM jsonb_array_elements(v_exp) e
  ON CONFLICT (period_entry_id, child_head_id) DO UPDATE
    SET amount = EXCLUDED.amount
    WHERE finance.expense_entry_lines.amount IS DISTINCT FROM EXCLUDED.amount;

  SELECT (SELECT count(*) FROM finance.revenue_entry_lines WHERE period_entry_id = v_pe.id)
       + (SELECT count(*) FROM finance.expense_entry_lines WHERE period_entry_id = v_pe.id)
    INTO v_count;
  IF v_count <> jsonb_array_length(v_rev) + jsonb_array_length(v_exp) THEN
    RAISE EXCEPTION 'The figures could not be saved completely (expected % lines, found %). Nothing was saved.',
      jsonb_array_length(v_rev) + jsonb_array_length(v_exp), v_count;
  END IF;

  INSERT INTO finance.period_entry_snapshots (
    period_entry_id, site_id, period_key, revision, source, request_id, status, notes,
    revenue_rows, expense_rows, actor_user_id, actor_email
  ) VALUES (
    v_pe.id, p_site_id, p_period_key, v_new_rev, v_source, p_request_id, v_status, p_notes,
    finance._period_lines_json(v_pe.id, 'revenue'), finance._period_lines_json(v_pe.id, 'expense'),
    v_uid, v_email
  ) ON CONFLICT (period_entry_id, revision) DO NOTHING;

  v_result := finance._result(true, 'OK', 'Saved', jsonb_build_object(
    'period_entry_id', v_pe.id, 'revision', v_new_rev, 'current_revision', v_new_rev,
    'expected_revision', v_expected));

  IF p_request_id IS NOT NULL THEN
    INSERT INTO finance.period_save_requests (request_id, kind, actor_user_id, site_id, period_key, result, payload_hash)
    VALUES (p_request_id, CASE WHEN v_source = 'restore' THEN 'restore' ELSE 'period' END,
            v_uid, p_site_id, p_period_key, v_result, v_hash)
    ON CONFLICT (request_id) DO NOTHING;
  END IF;

  PERFORM set_config('finance.atomic_save', 'off', true);
  PERFORM set_config('finance.request_id', '', true);
  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb, boolean) IS
  'Save one site-month (header + all lines) in one transaction. Rejects with REVISION_CONFLICT when '
  'p_expected_revision is not the current revision (0 = month must not exist yet). Idempotent on p_request_id. '
  'Line lists are required; emptying revenue / costs / reimbursements needs p_allow_clear = true (CONFIRM_CLEAR otherwise).';

-- 9. Restore a period to a snapshot (finance admin; goes through the same OCC path) ----------
CREATE OR REPLACE FUNCTION finance.restore_period_entry_snapshot(
  p_snapshot_id       bigint,
  p_expected_revision bigint,
  p_request_id        text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public
AS $$
DECLARE
  v_snap   finance.period_entry_snapshots%ROWTYPE;
  v_result jsonb;
BEGIN
  IF NOT finance.current_user_has_finance_admin() THEN
    RETURN finance._result(false, 'PERMISSION_DENIED', 'Only a Finance admin can restore figures.');
  END IF;
  SELECT * INTO v_snap FROM finance.period_entry_snapshots WHERE id = p_snapshot_id;
  IF NOT FOUND THEN
    RETURN finance._result(false, 'MISSING_PERIOD', 'Snapshot not found.');
  END IF;
  PERFORM set_config('finance.save_source', 'restore', true);
  v_result := finance.save_period_entry_atomic(
    v_snap.site_id, v_snap.period_key, v_snap.notes, v_snap.status,
    p_expected_revision, p_request_id, v_snap.revenue_rows, v_snap.expense_rows, true
  );
  PERFORM set_config('finance.save_source', '', true);
  RETURN v_result || jsonb_build_object('restored_from_snapshot', p_snapshot_id,
                                        'restored_from_revision', v_snap.revision);
END;
$$;

-- 10. Atomic Site Setup ------------------------------------------------------------------------
-- One call saves EVERY site the user changed, in ONE transaction (all or nothing):
--   * site details / structure / spreads are guarded by sites.setup_revision;
--   * each budget version is guarded by its own budget_versions.revision, so two people editing
--     different budget versions of the same site do not block each other;
--   * a new site is created inside the same transaction (no empty site left behind on failure).
CREATE OR REPLACE FUNCTION finance._apply_site_setup_change(p_change jsonb, p_uid uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public
AS $$
DECLARE
  v_create    jsonb := CASE WHEN jsonb_typeof(p_change -> 'create') = 'object' THEN p_change -> 'create' END;
  v_meta      jsonb := CASE WHEN jsonb_typeof(p_change -> 'meta') = 'object' THEN p_change -> 'meta' END;
  v_s_remove  uuid[] := ARRAY(SELECT jsonb_array_elements_text(coalesce(p_change -> 'structure_remove', '[]'::jsonb))::uuid);
  v_s_upsert  jsonb := coalesce(p_change -> 'structure_upsert', '[]'::jsonb);
  v_sp_remove text[] := ARRAY(SELECT jsonb_array_elements_text(coalesce(p_change -> 'spread_remove', '[]'::jsonb)));
  v_sp_upsert jsonb := coalesce(p_change -> 'spread_upsert', '[]'::jsonb);
  v_b_remove  jsonb := coalesce(p_change -> 'budget_remove', '[]'::jsonb);
  v_b_upsert  jsonb := coalesce(p_change -> 'budget_upsert', '[]'::jsonb);
  v_site      uuid;
  v_code      text;
  v_current   bigint;
  v_expected  bigint := coalesce((p_change ->> 'expected_setup_revision')::bigint, 0);
  v_has_setup boolean;
  v_new_rev   bigint;
  v_elem      jsonb;
  v_id        uuid;
  v_rev       bigint;
  v_bid       text;
  v_err       text;
  v_brevs     jsonb := '{}'::jsonb;
BEGIN
  v_has_setup := v_meta IS NOT NULL OR cardinality(v_s_remove) > 0 OR jsonb_array_length(v_s_upsert) > 0
              OR cardinality(v_sp_remove) > 0 OR jsonb_array_length(v_sp_upsert) > 0;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_sp_upsert) LOOP
    IF jsonb_typeof(v_elem -> 'total_amount') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_elem -> 'months') IS DISTINCT FROM 'number' THEN
      RETURN finance._result(false, 'INVALID_DATA',
        'A cost spread has a missing or invalid amount or number of months. Check it and save again.');
    END IF;
  END LOOP;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_b_upsert) LOOP
    v_err := coalesce(
      finance._validate_lines(coalesce(v_elem -> 'revenue_rows', '[]'::jsonb), 'revenue_head_id', 'revenue_heads'),
      finance._validate_lines(coalesce(v_elem -> 'expense_rows', '[]'::jsonb), 'child_head_id', 'expense_child_heads'));
    IF v_err IS NOT NULL THEN
      RETURN finance._result(false, 'INVALID_DATA', 'Budget: ' || v_err);
    END IF;
  END LOOP;

  IF v_create IS NOT NULL THEN
    IF NOT finance.current_user_has_finance_admin() THEN
      RETURN finance._result(false, 'PERMISSION_DENIED', 'Only a Finance admin can create sites.');
    END IF;
    v_code := nullif(btrim(v_create ->> 'code'), '');
    IF v_code IS NULL OR coalesce(btrim(v_create ->> 'name'), '') = '' THEN
      RETURN finance._result(false, 'INVALID_DATA', 'A new site needs a code and a name.');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('finance.site_code:' || v_code, 0));
    IF EXISTS (SELECT 1 FROM finance.sites WHERE code = v_code) THEN
      RETURN finance._result(false, 'REVISION_CONFLICT',
        format('A site with code "%s" was created by someone else meanwhile. Reload Site Ledger.', v_code),
        jsonb_build_object('site_code', v_code));
    END IF;
    PERFORM set_config('finance.atomic_save', 'on', true);
    INSERT INTO finance.sites (
      code, name, service_type, work_order_no, contract_start_period, contract_end_period,
      contract_start, contract_end, status, remarks, sort_order, setup_revision, created_by, updated_by
    ) VALUES (
      v_code, v_create ->> 'name', v_create ->> 'service_type', v_create ->> 'work_order_no',
      v_create ->> 'contract_start_period', v_create ->> 'contract_end_period',
      (v_create ->> 'contract_start')::date, (v_create ->> 'contract_end')::date,
      coalesce(v_create ->> 'status', 'active'), v_create ->> 'remarks',
      coalesce((v_create ->> 'sort_order')::integer, 0), 1, p_uid, p_uid
    ) RETURNING id INTO v_site;
    v_current := 1;
    v_new_rev := 1;
  ELSE
    v_site := nullif(p_change ->> 'site_id', '')::uuid;
    IF v_site IS NULL OR NOT EXISTS (SELECT 1 FROM finance.sites WHERE id = v_site) THEN
      RETURN finance._result(false, 'MISSING_SITE', 'Site not found — it may have been deleted. Reload Site Ledger.',
        jsonb_build_object('site_id', v_site));
    END IF;
    IF NOT finance.current_user_can_access_site(v_site) THEN
      RETURN finance._result(false, 'PERMISSION_DENIED', 'You do not have permission to edit this site''s setup.',
        jsonb_build_object('site_id', v_site));
    END IF;
    -- Site details were admin-only under RLS; keep it that way.
    IF v_meta IS NOT NULL AND NOT finance.current_user_has_finance_admin() THEN
      RETURN finance._result(false, 'PERMISSION_DENIED', 'Only a Finance admin can change site details.',
        jsonb_build_object('site_id', v_site));
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('finance.setup:' || v_site::text, 0));
    SELECT setup_revision, code INTO v_current, v_code FROM finance.sites WHERE id = v_site FOR UPDATE;
    IF v_has_setup AND v_expected <> v_current THEN
      RETURN finance._result(false, 'REVISION_CONFLICT',
        format('Site Setup of %s was saved by someone else after you opened it. Nothing was overwritten.', v_code),
        jsonb_build_object('site_id', v_site, 'site_code', v_code, 'expected_revision', v_expected,
                           'current_revision', v_current, 'setup_revision', v_current));
    END IF;
    v_new_rev := CASE WHEN v_has_setup THEN v_current + 1 ELSE v_current END;
  END IF;

  -- Budget version checks (before any write).
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_b_remove) LOOP
    v_bid := v_elem ->> 'browser_id';
    v_id := NULL; v_rev := NULL;
    SELECT id, revision INTO v_id, v_rev FROM finance.budget_versions
     WHERE site_id = v_site AND (external_id = v_bid OR id::text = v_bid)
     ORDER BY (external_id = v_bid) DESC NULLS LAST LIMIT 1;
    IF v_id IS NOT NULL AND v_rev IS DISTINCT FROM (v_elem ->> 'expected_revision')::bigint THEN
      RETURN finance._result(false, 'REVISION_CONFLICT',
        format('A budget of %s was changed by someone else after you opened it. Nothing was overwritten.', v_code),
        jsonb_build_object('site_id', v_site, 'site_code', v_code, 'budget_id', v_bid,
                           'expected_revision', (v_elem ->> 'expected_revision')::bigint, 'current_revision', v_rev));
    END IF;
  END LOOP;
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_b_upsert) LOOP
    v_bid := v_elem ->> 'browser_id';
    IF coalesce(v_bid, '') = '' OR coalesce(v_elem ->> 'effective_from', '') = '' THEN
      RETURN finance._result(false, 'INVALID_DATA', 'A budget is missing its start month. Check it and save again.');
    END IF;
    v_id := NULL; v_rev := NULL;
    SELECT id, revision INTO v_id, v_rev FROM finance.budget_versions
     WHERE site_id = v_site AND (external_id = v_bid OR id::text = v_bid)
     ORDER BY (external_id = v_bid) DESC NULLS LAST LIMIT 1;
    IF (v_elem ->> 'expected_revision') IS NULL THEN
      IF v_id IS NOT NULL OR EXISTS (SELECT 1 FROM finance.budget_versions
                                      WHERE site_id = v_site AND effective_from = v_elem ->> 'effective_from') THEN
        RETURN finance._result(false, 'REVISION_CONFLICT',
          format('A budget from %s for %s was created by someone else meanwhile. Nothing was overwritten.',
                 v_elem ->> 'effective_from', v_code),
          jsonb_build_object('site_id', v_site, 'site_code', v_code, 'budget_id', v_bid));
      END IF;
    ELSIF v_id IS NULL OR v_rev <> (v_elem ->> 'expected_revision')::bigint THEN
      RETURN finance._result(false, 'REVISION_CONFLICT',
        format('A budget of %s was changed or removed by someone else after you opened it. Nothing was overwritten.', v_code),
        jsonb_build_object('site_id', v_site, 'site_code', v_code, 'budget_id', v_bid,
                           'expected_revision', (v_elem ->> 'expected_revision')::bigint, 'current_revision', v_rev));
    END IF;
  END LOOP;

  PERFORM set_config('finance.atomic_save', 'on', true);

  -- Site details (whitelist; code / sort order are never changed here) + setup revision.
  IF v_create IS NULL THEN
    UPDATE finance.sites s SET
      name                  = CASE WHEN v_meta ? 'name' THEN v_meta ->> 'name' ELSE s.name END,
      service_type          = CASE WHEN v_meta ? 'service_type' THEN v_meta ->> 'service_type' ELSE s.service_type END,
      work_order_no         = CASE WHEN v_meta ? 'work_order_no' THEN v_meta ->> 'work_order_no' ELSE s.work_order_no END,
      contract_start_period = CASE WHEN v_meta ? 'contract_start_period' THEN v_meta ->> 'contract_start_period' ELSE s.contract_start_period END,
      contract_end_period   = CASE WHEN v_meta ? 'contract_end_period' THEN v_meta ->> 'contract_end_period' ELSE s.contract_end_period END,
      contract_start        = CASE WHEN v_meta ? 'contract_start' THEN (v_meta ->> 'contract_start')::date ELSE s.contract_start END,
      contract_end          = CASE WHEN v_meta ? 'contract_end' THEN (v_meta ->> 'contract_end')::date ELSE s.contract_end END,
      status                = CASE WHEN v_meta ? 'status' THEN v_meta ->> 'status' ELSE s.status END,
      remarks               = CASE WHEN v_meta ? 'remarks' THEN v_meta ->> 'remarks' ELSE s.remarks END,
      updated_by            = CASE WHEN v_meta IS NOT NULL THEN p_uid ELSE s.updated_by END,
      setup_revision        = v_new_rev
    WHERE s.id = v_site;
  END IF;

  -- Structure. Removing a component never deletes its figures (lines stay for history).
  DELETE FROM finance.site_expense_structure
   WHERE site_id = v_site AND child_head_id = ANY(v_s_remove);
  INSERT INTO finance.site_expense_structure (site_id, parent_head_id, child_head_id, sort_order)
  SELECT v_site, (e ->> 'parent_head_id')::uuid, (e ->> 'child_head_id')::uuid, coalesce((e ->> 'sort_order')::integer, 0)
    FROM jsonb_array_elements(v_s_upsert) e
  ON CONFLICT (site_id, child_head_id) DO UPDATE
    SET parent_head_id = EXCLUDED.parent_head_id, sort_order = EXCLUDED.sort_order
    WHERE (finance.site_expense_structure.parent_head_id, finance.site_expense_structure.sort_order)
          IS DISTINCT FROM (EXCLUDED.parent_head_id, EXCLUDED.sort_order);

  -- Spreads.
  DELETE FROM finance.cost_allocations
   WHERE site_id = v_site AND (external_id = ANY(v_sp_remove) OR id::text = ANY(v_sp_remove));
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_sp_upsert) LOOP
    v_bid := v_elem ->> 'browser_id';
    IF coalesce(v_bid, '') = '' THEN
      RAISE EXCEPTION 'A cost spread could not be identified. Reload Site Ledger and try again.';
    END IF;
    v_id := NULL;
    SELECT id INTO v_id FROM finance.cost_allocations
     WHERE site_id = v_site AND (external_id = v_bid OR id::text = v_bid)
     ORDER BY (external_id = v_bid) DESC NULLS LAST LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE finance.cost_allocations SET
        child_head_id = (v_elem ->> 'child_head_id')::uuid,
        total_amount  = (v_elem ->> 'total_amount')::numeric,
        start_period  = v_elem ->> 'start_period',
        months        = (v_elem ->> 'months')::integer,
        spread_mode   = coalesce(v_elem ->> 'spread_mode', 'fixed'),
        note          = v_elem ->> 'note',
        external_id   = v_bid,
        updated_by    = p_uid
      WHERE id = v_id;
    ELSE
      INSERT INTO finance.cost_allocations (
        site_id, child_head_id, total_amount, start_period, months, spread_mode, note, external_id, created_by, updated_by
      ) VALUES (
        v_site, (v_elem ->> 'child_head_id')::uuid, (v_elem ->> 'total_amount')::numeric,
        v_elem ->> 'start_period', (v_elem ->> 'months')::integer,
        coalesce(v_elem ->> 'spread_mode', 'fixed'), v_elem ->> 'note', v_bid, p_uid, p_uid
      );
    END IF;
  END LOOP;

  -- Budgets. Lines cascade with their version; history triggers record every deleted line.
  DELETE FROM finance.budget_versions
   WHERE site_id = v_site
     AND (external_id IN (SELECT e ->> 'browser_id' FROM jsonb_array_elements(v_b_remove) e)
          OR id::text IN (SELECT e ->> 'browser_id' FROM jsonb_array_elements(v_b_remove) e));
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_b_upsert) LOOP
    v_bid := v_elem ->> 'browser_id';
    v_id := NULL;
    SELECT id INTO v_id FROM finance.budget_versions
     WHERE site_id = v_site AND (external_id = v_bid OR id::text = v_bid)
     ORDER BY (external_id = v_bid) DESC NULLS LAST LIMIT 1;
    IF v_id IS NOT NULL THEN
      -- The existing status (draft / active / superseded / archived) is kept as it is.
      UPDATE finance.budget_versions SET
        effective_from = v_elem ->> 'effective_from',
        note           = v_elem ->> 'note',
        external_id    = v_bid,
        revision       = revision + 1,
        updated_by     = p_uid
      WHERE id = v_id
      RETURNING revision INTO v_rev;
    ELSE
      INSERT INTO finance.budget_versions (site_id, effective_from, note, status, external_id, revision, created_by, updated_by)
      VALUES (v_site, v_elem ->> 'effective_from', v_elem ->> 'note', 'active', v_bid, 1, p_uid, p_uid)
      RETURNING id, revision INTO v_id, v_rev;
    END IF;
    v_brevs := v_brevs || jsonb_build_object(v_bid, v_rev);

    DELETE FROM finance.budget_revenue_lines l
     WHERE l.budget_version_id = v_id
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v_elem -> 'revenue_rows', '[]'::jsonb)) e
                        WHERE (e ->> 'revenue_head_id')::uuid = l.revenue_head_id);
    INSERT INTO finance.budget_revenue_lines (budget_version_id, revenue_head_id, amount)
    SELECT v_id, (e ->> 'revenue_head_id')::uuid, (e ->> 'amount')::numeric
      FROM jsonb_array_elements(coalesce(v_elem -> 'revenue_rows', '[]'::jsonb)) e
    ON CONFLICT (budget_version_id, revenue_head_id) DO UPDATE SET amount = EXCLUDED.amount
      WHERE finance.budget_revenue_lines.amount IS DISTINCT FROM EXCLUDED.amount;

    DELETE FROM finance.budget_expense_lines l
     WHERE l.budget_version_id = v_id
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v_elem -> 'expense_rows', '[]'::jsonb)) e
                        WHERE (e ->> 'child_head_id')::uuid = l.child_head_id);
    INSERT INTO finance.budget_expense_lines (budget_version_id, child_head_id, amount)
    SELECT v_id, (e ->> 'child_head_id')::uuid, (e ->> 'amount')::numeric
      FROM jsonb_array_elements(coalesce(v_elem -> 'expense_rows', '[]'::jsonb)) e
    ON CONFLICT (budget_version_id, child_head_id) DO UPDATE SET amount = EXCLUDED.amount
      WHERE finance.budget_expense_lines.amount IS DISTINCT FROM EXCLUDED.amount;
  END LOOP;

  PERFORM set_config('finance.atomic_save', 'off', true);
  RETURN finance._result(true, 'OK', 'Saved', jsonb_build_object(
    'site_id', v_site, 'site_code', v_code, 'created', v_create IS NOT NULL,
    'setup_revision', v_new_rev, 'current_revision', v_new_rev, 'expected_revision', v_expected,
    'budget_revisions', v_brevs));
END;
$$;

DROP FUNCTION IF EXISTS finance.apply_site_setup_batch(text, jsonb);
CREATE OR REPLACE FUNCTION finance.apply_site_setup_batch(
  p_request_id           text,
  p_changes              jsonb,   -- [{site_id | create:{code,name,…}, expected_setup_revision, meta, structure_remove,
                                  --   structure_upsert, spread_remove, spread_upsert, budget_remove, budget_upsert}]
  p_retire_child_heads   uuid[] DEFAULT '{}',  -- library cost lines the user removed
  p_retire_parent_heads  uuid[] DEFAULT '{}'   -- library groups the user removed
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_prev    record;
  v_change  jsonb;
  v_one     jsonb;
  v_fail    jsonb;
  v_results jsonb := '[]'::jsonb;
  v_result  jsonb;
  v_hash    text;
  v_child   uuid;
  v_kept    uuid[] := '{}';
  v_removed uuid[] := '{}';
  v_pkept   uuid[] := '{}';
  v_premov  uuid[] := '{}';
  v_retire  uuid[] := coalesce(p_retire_child_heads, '{}');
  v_pretire uuid[] := coalesce(p_retire_parent_heads, '{}');
BEGIN
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'array'
     OR (jsonb_array_length(p_changes) = 0 AND cardinality(v_retire) = 0 AND cardinality(v_pretire) = 0) THEN
    RETURN finance._result(false, 'INVALID_DATA', 'There are no changes to save.');
  END IF;
  -- Only a Finance admin changes the shared library; for anyone else removals are reported as kept
  -- (their site changes are still saved, as before).
  IF (cardinality(v_retire) > 0 OR cardinality(v_pretire) > 0) AND NOT finance.current_user_has_finance_admin() THEN
    v_kept := v_retire;
    v_pkept := v_pretire;
    v_retire := '{}';
    v_pretire := '{}';
  END IF;
  v_hash := md5(jsonb_build_object('changes', p_changes,
                                   'retire_child', to_jsonb(v_retire), 'retire_parent', to_jsonb(v_pretire))::text);

  IF p_request_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('finance.request:' || p_request_id, 0));
    SELECT r.result, r.actor_user_id, r.kind, r.payload_hash INTO v_prev
    FROM finance.period_save_requests r WHERE r.request_id = p_request_id;
    IF FOUND THEN
      IF v_prev.actor_user_id IS DISTINCT FROM v_uid OR v_prev.kind <> 'setup'
         OR v_prev.payload_hash IS DISTINCT FROM v_hash THEN
        RETURN finance._result(false, 'DUPLICATE_REQUEST',
          'This Site Setup save was already used for different changes. Nothing was written; save again.');
      END IF;
      RETURN v_prev.result || jsonb_build_object('idempotent_replay', true);
    END IF;
  END IF;

  PERFORM set_config('finance.request_id', coalesce(p_request_id, ''), true);
  BEGIN
    -- Fixed lock order (existing sites by id, then new sites by code) → no deadlocks between batches.
    FOR v_change IN
      SELECT value FROM jsonb_array_elements(p_changes)
      ORDER BY (value ? 'create'), coalesce(value ->> 'site_id', value -> 'create' ->> 'code')
    LOOP
      v_one := finance._apply_site_setup_change(v_change, v_uid);
      IF NOT coalesce((v_one ->> 'ok')::boolean, false) THEN
        v_fail := v_one;
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = '__finance_setup_batch_abort__';
      END IF;
      v_results := v_results || jsonb_build_array(v_one);
    END LOOP;

    -- Library removals, in the SAME transaction as the structure changes above: a cost line is
    -- deleted only if nothing anywhere still uses it (no site, figure, budget or spread), otherwise
    -- it is kept and reported. Never deletes figures.
    PERFORM set_config('finance.atomic_save', 'off', true);  -- let the setup triggers bump revisions
    FOREACH v_child IN ARRAY v_retire LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('finance.head:' || v_child::text, 0));
      IF EXISTS (SELECT 1 FROM finance.site_expense_structure WHERE child_head_id = v_child)
         OR EXISTS (SELECT 1 FROM finance.expense_entry_lines WHERE child_head_id = v_child)
         OR EXISTS (SELECT 1 FROM finance.budget_expense_lines WHERE child_head_id = v_child)
         OR EXISTS (SELECT 1 FROM finance.cost_allocations WHERE child_head_id = v_child) THEN
        v_kept := v_kept || v_child;
      ELSE
        BEGIN
          DELETE FROM finance.expense_child_heads WHERE id = v_child;
        EXCEPTION WHEN foreign_key_violation THEN
          UPDATE finance.expense_child_heads SET is_active = false WHERE id = v_child;
        END;
        v_removed := v_removed || v_child;
      END IF;
    END LOOP;
    FOREACH v_child IN ARRAY v_pretire LOOP
      IF EXISTS (SELECT 1 FROM finance.expense_child_heads WHERE parent_head_id = v_child)
         OR EXISTS (SELECT 1 FROM finance.site_expense_structure WHERE parent_head_id = v_child) THEN
        v_pkept := v_pkept || v_child;
      ELSE
        BEGIN
          DELETE FROM finance.expense_parent_heads WHERE id = v_child;
        EXCEPTION WHEN foreign_key_violation THEN
          UPDATE finance.expense_parent_heads SET is_active = false WHERE id = v_child;
        END;
        v_premov := v_premov || v_child;
      END IF;
    END LOOP;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = '__finance_setup_batch_abort__' THEN
      -- Everything in this batch was rolled back; report the site that blocked it.
      PERFORM set_config('finance.atomic_save', 'off', true);
      RETURN v_fail || jsonb_build_object('rolled_back', true);
    END IF;
    RAISE;
  END;

  v_result := finance._result(true, 'OK', 'Saved', jsonb_build_object(
    'sites', v_results,
    'heads_removed', to_jsonb(v_removed), 'heads_kept', to_jsonb(v_kept),
    'parents_removed', to_jsonb(v_premov), 'parents_kept', to_jsonb(v_pkept)));
  IF p_request_id IS NOT NULL THEN
    INSERT INTO finance.period_save_requests (request_id, kind, actor_user_id, result, payload_hash)
    VALUES (p_request_id, 'setup', v_uid, v_result, v_hash)
    ON CONFLICT (request_id) DO NOTHING;
  END IF;
  PERFORM set_config('finance.atomic_save', 'off', true);
  PERFORM set_config('finance.request_id', '', true);
  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION finance.apply_site_setup_batch(text, jsonb, uuid[], uuid[]) IS
  'Save Site Setup for one or more sites in ONE transaction (all or nothing). Site details / '
  'structure / spreads are guarded by sites.setup_revision, each budget version by its own revision. '
  'Idempotent on p_request_id.';

-- Delete a whole site: finance admin, must type the site code, revision-checked. Every figure,
-- budget and setup row removed by the cascade is recorded in the history tables.
CREATE OR REPLACE FUNCTION finance.delete_site_atomic(
  p_site_id                 uuid,
  p_expected_setup_revision bigint,
  p_confirm_code            text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public
AS $$
DECLARE
  v_code    text;
  v_current bigint;
  v_periods integer;
BEGIN
  IF NOT finance.current_user_has_finance_admin() THEN
    RETURN finance._result(false, 'PERMISSION_DENIED', 'Only a Finance admin can delete sites.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('finance.setup:' || coalesce(p_site_id::text, ''), 0));
  SELECT code, setup_revision INTO v_code, v_current FROM finance.sites WHERE id = p_site_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN finance._result(true, 'OK', 'Already deleted', jsonb_build_object('deleted', false));
  END IF;
  IF p_confirm_code IS DISTINCT FROM v_code THEN
    RETURN finance._result(false, 'INVALID_DATA', 'Site code confirmation does not match.');
  END IF;
  IF coalesce(p_expected_setup_revision, 0) <> v_current THEN
    RETURN finance._result(false, 'REVISION_CONFLICT',
      format('Site %s was changed by someone else after you opened it. Reload before deleting.', v_code),
      jsonb_build_object('expected_revision', p_expected_setup_revision, 'current_revision', v_current));
  END IF;
  SELECT count(*) INTO v_periods FROM finance.period_entries WHERE site_id = p_site_id;
  DELETE FROM finance.sites WHERE id = p_site_id;
  RETURN finance._result(true, 'OK', 'Site deleted', jsonb_build_object('deleted', true, 'site_code', v_code,
    'periods_removed', v_periods));
END;
$$;

-- 11. Safe cost-head removal (replaces the client-side cross-site delete) --------------------
-- Never deletes figures, budgets or spreads. A head that is used by any data is only
-- deactivated. A head assigned to sites (but with no data) is removed from those sites only when
-- the caller confirms the exact number of affected sites.
-- Structure delete + head delete run in ONE subtransaction under an advisory lock shared with
-- apply_site_setup_batch (finance.head:<id>), so a concurrent FK reference cannot leave the head
-- deactivated with its site assignments already gone.
CREATE OR REPLACE FUNCTION finance.retire_expense_child_head(
  p_child_id           uuid,
  p_confirm_site_count integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public
AS $$
DECLARE
  v_sites   integer;
  v_entry   integer;
  v_budget  integer;
  v_spread  integer;
  v_impact  jsonb;
BEGIN
  IF p_child_id IS NULL THEN
    RETURN finance._result(false, 'INVALID_DATA', 'Choose a cost line to remove.');
  END IF;
  IF NOT finance.current_user_has_finance_admin() THEN
    RETURN finance._result(false, 'PERMISSION_DENIED', 'Only a Finance admin can remove cost heads.');
  END IF;

  -- Same lock key as apply_site_setup_batch library removals — serialise head retirement.
  PERFORM pg_advisory_xact_lock(hashtextextended('finance.head:' || p_child_id::text, 0));

  IF NOT EXISTS (SELECT 1 FROM finance.expense_child_heads WHERE id = p_child_id) THEN
    RETURN finance._result(true, 'OK', 'Already removed', jsonb_build_object('action', 'none'));
  END IF;

  -- Counts under the lock so a concurrent setup/figure write cannot race the decision.
  SELECT count(DISTINCT site_id) INTO v_sites FROM finance.site_expense_structure WHERE child_head_id = p_child_id;
  SELECT count(*) INTO v_entry  FROM finance.expense_entry_lines  WHERE child_head_id = p_child_id;
  SELECT count(*) INTO v_budget FROM finance.budget_expense_lines WHERE child_head_id = p_child_id;
  SELECT count(*) INTO v_spread FROM finance.cost_allocations     WHERE child_head_id = p_child_id;
  v_impact := jsonb_build_object('sites', v_sites, 'entry_lines', v_entry,
                                 'budget_lines', v_budget, 'spreads', v_spread);

  IF v_entry > 0 OR v_budget > 0 OR v_spread > 0 THEN
    UPDATE finance.expense_child_heads SET is_active = false WHERE id = p_child_id;
    RETURN finance._result(true, 'OK',
      'Cost head deactivated. It has figures, budgets or spreads, which are kept.',
      jsonb_build_object('action', 'deactivated', 'impact', v_impact));
  END IF;

  IF v_sites > 0 AND p_confirm_site_count IS DISTINCT FROM v_sites THEN
    RETURN finance._result(false, 'DEPENDENCY_VIOLATION',
      format('This cost head is assigned to %s site(s). Confirm removing it from all of them.', v_sites),
      jsonb_build_object('impact', v_impact));
  END IF;

  BEGIN
    DELETE FROM finance.site_expense_structure WHERE child_head_id = p_child_id;
    DELETE FROM finance.expense_child_heads WHERE id = p_child_id;
    RETURN finance._result(true, 'OK', 'Cost head removed.',
      jsonb_build_object('action', 'deleted', 'impact', v_impact));
  EXCEPTION WHEN foreign_key_violation THEN
    -- Subtransaction rolls back the structure DELETE above — site assignments stay intact.
    UPDATE finance.expense_child_heads SET is_active = false WHERE id = p_child_id;
    SELECT count(DISTINCT site_id) INTO v_sites FROM finance.site_expense_structure WHERE child_head_id = p_child_id;
    SELECT count(*) INTO v_entry  FROM finance.expense_entry_lines  WHERE child_head_id = p_child_id;
    SELECT count(*) INTO v_budget FROM finance.budget_expense_lines WHERE child_head_id = p_child_id;
    SELECT count(*) INTO v_spread FROM finance.cost_allocations     WHERE child_head_id = p_child_id;
    v_impact := jsonb_build_object('sites', v_sites, 'entry_lines', v_entry,
                                   'budget_lines', v_budget, 'spreads', v_spread);
    RETURN finance._result(true, 'OK',
      'Cost head deactivated (still referenced). Site assignments are unchanged.',
      jsonb_build_object('action', 'deactivated', 'impact', v_impact));
  END;
END;
$$;

CREATE OR REPLACE FUNCTION finance.retire_expense_parent_head(
  p_parent_id          uuid,
  p_fallback_parent_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance, public
AS $$
DECLARE
  v_struct integer;
BEGIN
  IF p_parent_id IS NULL THEN
    RETURN finance._result(false, 'INVALID_DATA', 'Choose a cost group to remove.');
  END IF;
  IF NOT finance.current_user_has_finance_admin() THEN
    RETURN finance._result(false, 'PERMISSION_DENIED', 'Only a Finance admin can remove cost groups.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('finance.parent:' || p_parent_id::text, 0));
  SELECT count(*) INTO v_struct FROM finance.site_expense_structure WHERE parent_head_id = p_parent_id;
  IF v_struct > 0 THEN
    RETURN finance._result(false, 'DEPENDENCY_VIOLATION',
      format('This cost group is used by %s site component(s). Remove it from those sites in Site Setup first.', v_struct),
      jsonb_build_object('impact', jsonb_build_object('structure_rows', v_struct)));
  END IF;
  IF EXISTS (SELECT 1 FROM finance.expense_child_heads WHERE parent_head_id = p_parent_id) THEN
    IF p_fallback_parent_id IS NULL OR p_fallback_parent_id = p_parent_id
       OR NOT EXISTS (SELECT 1 FROM finance.expense_parent_heads WHERE id = p_fallback_parent_id) THEN
      RETURN finance._result(false, 'DEPENDENCY_VIOLATION',
        'This cost group still has cost lines. Choose another group to move them to.');
    END IF;
    UPDATE finance.expense_child_heads SET parent_head_id = p_fallback_parent_id WHERE parent_head_id = p_parent_id;
  END IF;
  BEGIN
    DELETE FROM finance.expense_parent_heads WHERE id = p_parent_id;
    RETURN finance._result(true, 'OK', 'Cost group removed.', jsonb_build_object('action', 'deleted'));
  EXCEPTION WHEN foreign_key_violation THEN
    UPDATE finance.expense_parent_heads SET is_active = false WHERE id = p_parent_id;
    RETURN finance._result(true, 'OK', 'Cost group deactivated (still referenced).', jsonb_build_object('action', 'deactivated'));
  END;
END;
$$;

-- 12. Housekeeping ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION finance.purge_period_save_requests(p_older_than interval DEFAULT interval '30 days')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = finance
AS $$
DECLARE
  v_n integer;
BEGIN
  DELETE FROM finance.period_save_requests WHERE created_at < now() - p_older_than;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- 13. Privileges + RLS for the new objects ---------------------------------------------------
-- (finance schema default privileges grant ALL on new tables — take that back explicitly.)
REVOKE ALL ON finance.figure_change_history  FROM anon, authenticated;
REVOKE ALL ON finance.period_entry_snapshots FROM anon, authenticated;
REVOKE ALL ON finance.period_save_requests   FROM anon, authenticated;
REVOKE ALL ON SEQUENCE finance.figure_change_history_id_seq  FROM anon, authenticated;
REVOKE ALL ON SEQUENCE finance.period_entry_snapshots_id_seq FROM anon, authenticated;

ALTER TABLE finance.figure_change_history  ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.period_entry_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.period_save_requests   ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON finance.figure_change_history  TO authenticated;
GRANT SELECT ON finance.period_entry_snapshots TO authenticated;

DROP POLICY IF EXISTS figure_change_history_read ON finance.figure_change_history;
CREATE POLICY figure_change_history_read ON finance.figure_change_history
  FOR SELECT TO authenticated USING (finance.current_user_has_finance_admin());

DROP POLICY IF EXISTS period_entry_snapshots_read ON finance.period_entry_snapshots;
CREATE POLICY period_entry_snapshots_read ON finance.period_entry_snapshots
  FOR SELECT TO authenticated USING (finance.current_user_can_access_site(site_id));

GRANT ALL ON finance.figure_change_history, finance.period_entry_snapshots, finance.period_save_requests
  TO service_role;

-- Internal helpers: not callable through the API.
REVOKE ALL ON FUNCTION finance._in_atomic_save()                   FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance._current_request_id()               FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance._notes_core(text)                   FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance._period_lines_json(uuid, text)      FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance._result(boolean, text, text, jsonb) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance._period_server_snapshot(uuid)       FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance._lines_map(jsonb, text)             FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance._validate_lines(jsonb, text, text)  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.period_entries_revision_guard()     FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.period_lines_touch_parent()         FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.sites_setup_revision_guard()        FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.setup_rows_touch_site()             FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.budget_versions_revision_guard()    FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.remember_deleted_parent()           FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.purge_period_save_requests(interval) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION finance.purge_period_save_requests(interval) TO service_role;

-- Public RPCs.
REVOKE ALL ON FUNCTION finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb, boolean) FROM public, anon;
REVOKE ALL ON FUNCTION finance.restore_period_entry_snapshot(bigint, bigint, text) FROM public, anon;
REVOKE ALL ON FUNCTION finance.apply_site_setup_batch(text, jsonb, uuid[], uuid[]) FROM public, anon;
REVOKE ALL ON FUNCTION finance.delete_site_atomic(uuid, bigint, text) FROM public, anon;
REVOKE ALL ON FUNCTION finance._apply_site_setup_change(jsonb, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION finance.retire_expense_child_head(uuid, integer) FROM public, anon;
REVOKE ALL ON FUNCTION finance.retire_expense_parent_head(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION finance.save_period_entry_atomic(uuid, text, text, text, bigint, text, jsonb, jsonb, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION finance.restore_period_entry_snapshot(bigint, bigint, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION finance.apply_site_setup_batch(text, jsonb, uuid[], uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION finance.delete_site_atomic(uuid, bigint, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION finance.retire_expense_child_head(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION finance.retire_expense_parent_head(uuid, uuid) TO authenticated, service_role;

-- 14. Re-apply after a rollback -------------------------------------------------------------
-- While rolled back, writes did not bump revisions. Advance every counter once and snapshot every
-- month again, so no browser can save with a revision it read during that window.
DO $$
DECLARE
  v_rolled_back timestamptz;
BEGIN
  SELECT rolled_back_at INTO v_rolled_back FROM finance.pl_occ_state WHERE id = 1;
  IF v_rolled_back IS NULL THEN
    INSERT INTO finance.pl_occ_state (id, installed_at, rolled_back_at) VALUES (1, now(), NULL)
    ON CONFLICT (id) DO UPDATE SET installed_at = coalesce(finance.pl_occ_state.installed_at, now());
    RETURN;
  END IF;
  PERFORM set_config('finance.atomic_save', 'on', true);
  UPDATE finance.period_entries  SET revision = revision + 1;
  UPDATE finance.sites           SET setup_revision = setup_revision + 1;
  UPDATE finance.budget_versions SET revision = revision + 1;
  PERFORM set_config('finance.atomic_save', 'off', true);
  INSERT INTO finance.period_entry_snapshots (
    period_entry_id, site_id, period_key, revision, source, status, notes, revenue_rows, expense_rows
  )
  SELECT pe.id, pe.site_id, pe.period_key, pe.revision, 'baseline', pe.status, pe.notes,
         finance._period_lines_json(pe.id, 'revenue'), finance._period_lines_json(pe.id, 'expense')
  FROM finance.period_entries pe
  ON CONFLICT (period_entry_id, revision) DO NOTHING;
  UPDATE finance.pl_occ_state SET installed_at = now(), rolled_back_at = NULL WHERE id = 1;
END
$$;

NOTIFY pgrst, 'reload schema';
