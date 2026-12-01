-- Rollback: unlink the four NH/PH tour links and remove only the credits
-- created for those employee+dates (unconsumed register_pod only).
-- Does not restore other employees or unrelated ledger rows.

DO $$
DECLARE
  v_row record;
BEGIN
  FOR v_row IN
    SELECT *
    FROM (
      VALUES
        ('FTC-25', date '2026-11-09', 'd505780c-4a20-469e-a230-d4d74b31fe06'::uuid),
        ('FTC-67', date '2026-11-09', 'b8b6d503-df97-4b50-ae69-fec2d0e1310f'::uuid),
        ('10376',  date '2026-11-09', '6a3bb7c3-b620-43be-9fba-1f2498e087b0'::uuid),
        ('10376',  date '2026-11-10', 'e546a166-1a1d-4655-8a5a-c6ebc6ff195f'::uuid)
    ) AS t(employee_code, register_date, tour_request_id)
  LOOP
    UPDATE public.admin_attendance_register r
    SET
      tour_request_id = NULL,
      mark_remark = NULL,
      updated_at = now()
    WHERE indus_one.comp_off_codes_match(r.employee_code, v_row.employee_code)
      AND r.register_date = v_row.register_date
      AND indus_one.comp_off_normalize_mark(r.mark) IN ('NH/PH', 'NHPH')
      AND r.tour_request_id = v_row.tour_request_id;

    DELETE FROM indus_one.comp_off_credits c
    WHERE indus_one.comp_off_norm_emp(c.employee_code)
        = indus_one.comp_off_norm_emp(v_row.employee_code)
      AND c.earned_date = v_row.register_date
      AND c.source_type = 'register_pod'
      AND coalesce(c.consumed_amount, 0) = 0
      AND c.status IN ('available', 'partial');
  END LOOP;
END;
$$;
