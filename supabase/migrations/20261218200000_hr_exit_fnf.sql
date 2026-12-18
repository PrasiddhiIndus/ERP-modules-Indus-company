-- HR / Admin Full & Final on top of My Indus resignations.
-- Reads indus_one.exit_requests (employee submit + HOD approval).
-- Stores settlement status here. Employee Master stays Active until F&F is Completed,
-- which then sets Inactive and the existing profile sync revokes login.

BEGIN;

DO $guard$
BEGIN
  IF to_regclass('indus_one.exit_requests') IS NULL THEN
    RAISE EXCEPTION 'indus_one.exit_requests is missing. Apply the My Indus Exit Organization migration before this one.';
  END IF;
END;
$guard$;

CREATE TABLE IF NOT EXISTS indus_one.exit_fnf (
  exit_request_id uuid PRIMARY KEY REFERENCES indus_one.exit_requests(id) ON DELETE CASCADE,
  fnf_status text NOT NULL DEFAULT 'initiated'
    CHECK (fnf_status IN ('initiated', 'held', 'completed')),
  salary_settled boolean NOT NULL DEFAULT false,
  slips_processed boolean NOT NULL DEFAULT false,
  recoveries_settled boolean NOT NULL DEFAULT false,
  settlement_completed boolean NOT NULL DEFAULT false,
  exit_documents_issued boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

COMMENT ON TABLE indus_one.exit_fnf IS
  'HR settlement record for one My Indus resignation. Created when the HOD approves.';

ALTER TABLE indus_one.exit_fnf ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON indus_one.exit_fnf FROM PUBLIC, anon, authenticated;

INSERT INTO indus_one.exit_fnf (exit_request_id, fnf_status)
SELECT r.id, 'initiated'
FROM indus_one.exit_requests r
WHERE r.status = 'approved'
ON CONFLICT (exit_request_id) DO NOTHING;

CREATE OR REPLACE FUNCTION indus_one.ensure_exit_fnf_on_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
BEGIN
  IF NEW.status = 'approved'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved') THEN
    INSERT INTO indus_one.exit_fnf (exit_request_id, fnf_status)
    VALUES (NEW.id, 'initiated')
    ON CONFLICT (exit_request_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_exit_fnf_on_approval ON indus_one.exit_requests;
CREATE TRIGGER trg_exit_fnf_on_approval
  AFTER INSERT OR UPDATE OF status ON indus_one.exit_requests
  FOR EACH ROW
  EXECUTE FUNCTION indus_one.ensure_exit_fnf_on_approval();

CREATE OR REPLACE FUNCTION indus_one.assert_hr_exit_access()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF NOT coalesce(public.current_user_has_admin_module_access(), false) THEN
    RAISE EXCEPTION 'Only HR and Admin can open full and final cases';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION indus_one.hr_exit_case_json(p_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
  SELECT indus_one.exit_request_json(r.id) || jsonb_build_object(
    'fnf_status', f.fnf_status,
    'salary_settled', coalesce(f.salary_settled, false),
    'slips_processed', coalesce(f.slips_processed, false),
    'recoveries_settled', coalesce(f.recoveries_settled, false),
    'settlement_completed', coalesce(f.settlement_completed, false),
    'exit_documents_issued', coalesce(f.exit_documents_issued, false),
    'fnf_completed_at', f.completed_at,
    'master_status', emp.status,
    'profile_active', prof.is_active
  )
  FROM indus_one.exit_requests r
  LEFT JOIN indus_one.exit_fnf f ON f.exit_request_id = r.id
  LEFT JOIN LATERAL (
    SELECT m.status
    FROM public.admin_ifsp_employee_master m
    WHERE m.id = r.employee_master_id
       OR (
         r.employee_master_id IS NULL
         AND public.norm_emp_code(m.employee_code) = public.norm_emp_code(r.employee_code)
       )
    ORDER BY CASE WHEN m.id = r.employee_master_id THEN 0 ELSE 1 END, m.id
    LIMIT 1
  ) emp ON true
  LEFT JOIN LATERAL (
    SELECT p.is_active
    FROM public.profiles p
    WHERE public.norm_emp_code(p.employee_code) = public.norm_emp_code(r.employee_code)
    ORDER BY p.updated_at DESC NULLS LAST
    LIMIT 1
  ) prof ON true
  WHERE r.id = p_id;
$$;

CREATE OR REPLACE FUNCTION indus_one.get_hr_exit_register()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_out jsonb;
BEGIN
  PERFORM indus_one.assert_hr_exit_access();

  SELECT coalesce(
    jsonb_agg(
      indus_one.hr_exit_case_json(r.id)
      ORDER BY coalesce(r.submitted_at, r.created_at) DESC
    ),
    '[]'::jsonb
  )
  INTO v_out
  FROM indus_one.exit_requests r
  WHERE r.status IN ('pending', 'approved', 'rejected', 'withdrawn');

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION indus_one.set_hr_exit_fnf(
  p_id uuid,
  p_fnf_status text,
  p_salary_settled boolean,
  p_slips_processed boolean,
  p_recoveries_settled boolean,
  p_settlement_completed boolean,
  p_exit_documents_issued boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, indus_one
SET row_security = off
AS $$
DECLARE
  v_req indus_one.exit_requests;
  v_fnf indus_one.exit_fnf;
  v_status text := lower(btrim(coalesce(p_fnf_status, '')));
  v_salary boolean := coalesce(p_salary_settled, false);
  v_slips boolean := coalesce(p_slips_processed, false);
  v_recoveries boolean := coalesce(p_recoveries_settled, false);
  v_settlement boolean := coalesce(p_settlement_completed, false);
  v_documents boolean := coalesce(p_exit_documents_issued, false);
  v_lwd date;
  v_actor text;
BEGIN
  PERFORM indus_one.assert_hr_exit_access();

  IF v_status NOT IN ('initiated', 'held', 'completed') THEN
    RAISE EXCEPTION 'Choose F&F Initiated, Held, or Completed.';
  END IF;

  SELECT * INTO v_req FROM indus_one.exit_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Resignation was not found.';
  END IF;
  IF v_req.status <> 'approved' THEN
    RAISE EXCEPTION 'F&F starts only after the HOD approves the resignation.';
  END IF;

  INSERT INTO indus_one.exit_fnf (exit_request_id, fnf_status)
  VALUES (p_id, 'initiated')
  ON CONFLICT (exit_request_id) DO NOTHING;

  SELECT * INTO v_fnf FROM indus_one.exit_fnf WHERE exit_request_id = p_id FOR UPDATE;
  IF v_fnf.fnf_status = 'completed' THEN
    RAISE EXCEPTION 'Completed F&F stays closed.';
  END IF;

  IF v_status = 'completed' AND NOT (
    v_salary AND v_slips AND v_recoveries AND v_settlement AND v_documents
  ) THEN
    RAISE EXCEPTION 'Settle salary, slips, recoveries, full and final, and exit documents before marking F&F Completed.';
  END IF;

  UPDATE indus_one.exit_fnf SET
    fnf_status = v_status,
    salary_settled = v_salary,
    slips_processed = v_slips,
    recoveries_settled = v_recoveries,
    settlement_completed = v_settlement,
    exit_documents_issued = v_documents,
    updated_by = auth.uid(),
    updated_at = now(),
    completed_at = CASE WHEN v_status = 'completed' THEN now() ELSE NULL END
  WHERE exit_request_id = p_id;

  IF v_status = 'completed' THEN
    v_lwd := coalesce(v_req.final_last_working_day, v_req.proposed_last_working_day);
    v_actor := nullif(btrim(coalesce(current_setting('request.jwt.claim.email', true), '')), '');

    UPDATE public.admin_ifsp_employee_master m
    SET
      status = 'Inactive',
      date_of_leaving = coalesce(v_lwd, m.date_of_leaving),
      date_of_resignation = coalesce(v_req.resignation_date, m.date_of_resignation),
      date_of_relieving = coalesce(v_lwd, m.date_of_relieving),
      fnf_done_date = current_date,
      status_reason = 'Full and final completed',
      status_changed_at = now(),
      status_changed_by = coalesce(v_actor, m.status_changed_by),
      updated_at = now()
    WHERE m.id = v_req.employee_master_id
       OR (
         v_req.employee_master_id IS NULL
         AND public.norm_emp_code(m.employee_code) = public.norm_emp_code(v_req.employee_code)
       );
  END IF;

  RETURN indus_one.hr_exit_case_json(p_id);
END;
$$;

REVOKE ALL ON FUNCTION indus_one.assert_hr_exit_access() FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.hr_exit_case_json(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.ensure_exit_fnf_on_approval() FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.get_hr_exit_register() FROM PUBLIC;
REVOKE ALL ON FUNCTION indus_one.set_hr_exit_fnf(uuid, text, boolean, boolean, boolean, boolean, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION indus_one.get_hr_exit_register() TO authenticated;
GRANT EXECUTE ON FUNCTION indus_one.set_hr_exit_fnf(uuid, text, boolean, boolean, boolean, boolean, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
