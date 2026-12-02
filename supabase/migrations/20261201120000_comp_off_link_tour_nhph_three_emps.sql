-- =============================================================================
-- Link approved tours on NH/PH cells + earn missing C/O for three employees only.
--
-- Root cause: syncApprovedToursToRegister / canTourSyncApplyToExisting skipped
-- existing auto_holiday NH/PH cells, so tour_request_id was never set and
-- indus_one.comp_off_earn_for_tour_weekoff_cell never ran. UI still showed P(OD)
-- via the tour overlay.
--
-- Scope (hard-coded — do not expand):
--   FTC-25  2026-11-09
--   FTC-67  2026-11-09
--   10376   2026-11-09
--   10376   2026-11-10
--
-- Safety:
--   * Keeps mark = NH/PH and mark_source = auto_holiday
--   * Sets tour_request_id + remark only when currently unlinked
--   * Earns via comp_off_earn_for_tour_weekoff_cell (no credit if any row exists)
--   * Does not touch other employees / dates / leave / punches
-- Rollback: supabase/rollbacks/20261201120000_comp_off_link_tour_nhph_three_emps_down.sql
-- =============================================================================

DO $$
DECLARE
  v_row record;
  v_added integer := 0;
  v_linked integer := 0;
BEGIN
  FOR v_row IN
    WITH targets (employee_code, register_date, tour_request_id) AS (
      VALUES
        ('FTC-25', date '2026-11-09', 'd505780c-4a20-469e-a230-d4d74b31fe06'::uuid),
        ('FTC-67', date '2026-11-09', 'b8b6d503-df97-4b50-ae69-fec2d0e1310f'::uuid),
        ('10376',  date '2026-11-09', '6a3bb7c3-b620-43be-9fba-1f2498e087b0'::uuid),
        ('10376',  date '2026-11-10', 'e546a166-1a1d-4655-8a5a-c6ebc6ff195f'::uuid)
    ),
    tour_meta AS (
      SELECT
        t.id,
        t.employee_code,
        t.from_date,
        t.to_date,
        t.status,
        nullif(
          btrim(
            concat_ws(
              ' — ',
              nullif(btrim(coalesce(t.location, '')), ''),
              nullif(
                btrim(coalesce(nullif(btrim(coalesce(t.reason, '')), ''), t.remarks)),
                ''
              )
            )
          ),
          ''
        ) AS remark
      FROM indus_one.admin_tour_requests t
      WHERE t.id IN (SELECT tour_request_id FROM targets)
        AND lower(btrim(coalesce(t.status, ''))) = 'approved'
    )
    SELECT
      r.id AS register_id,
      r.employee_code,
      r.register_date,
      r.mark,
      r.mark_source,
      r.tour_request_id AS existing_tour_id,
      tg.tour_request_id,
      tm.remark
    FROM targets tg
    JOIN public.admin_attendance_register r
      ON indus_one.comp_off_codes_match(r.employee_code, tg.employee_code)
     AND r.register_date = tg.register_date
    JOIN tour_meta tm
      ON tm.id = tg.tour_request_id
     AND indus_one.comp_off_codes_match(tm.employee_code, tg.employee_code)
     AND tg.register_date BETWEEN tm.from_date AND tm.to_date
    WHERE indus_one.comp_off_normalize_mark(r.mark) IN ('NH/PH', 'NHPH')
    ORDER BY r.employee_code, r.register_date
  LOOP
    -- Link tour without changing the holiday mark.
    IF v_row.existing_tour_id IS DISTINCT FROM v_row.tour_request_id
       OR (v_row.remark IS NOT NULL AND coalesce(btrim(v_row.remark), '') <> '') THEN
      UPDATE public.admin_attendance_register r
      SET
        tour_request_id = v_row.tour_request_id,
        mark_remark = coalesce(nullif(btrim(v_row.remark), ''), r.mark_remark),
        updated_at = now()
      WHERE r.id = v_row.register_id
        AND indus_one.comp_off_normalize_mark(r.mark) IN ('NH/PH', 'NHPH');
      IF FOUND THEN
        v_linked := v_linked + 1;
      END IF;
    END IF;

    -- Explicit earn (idempotent): trigger may already have run on tour_request_id update.
    IF indus_one.comp_off_earn_for_tour_weekoff_cell(
      v_row.register_id,
      v_row.employee_code,
      v_row.register_date,
      'NH/PH',
      v_row.tour_request_id
    ) THEN
      v_added := v_added + 1;
      RAISE NOTICE 'C/O credited: % on %', v_row.employee_code, v_row.register_date;
    ELSE
      RAISE NOTICE 'C/O link/earn no-op (already present or ineligible): % on %',
        v_row.employee_code, v_row.register_date;
    END IF;
  END LOOP;

  RAISE NOTICE 'NH/PH tour link repair (3 emps): linked=%, credits_added=%', v_linked, v_added;
END;
$$;
