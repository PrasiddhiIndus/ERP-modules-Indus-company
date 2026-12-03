-- =============================================================================
-- Half-day WFH register mark allow-list (ERP parity with Indus One)
--
-- Shared production already has Indus One's portion engine:
--   wfh_requests, wfh_attendance_marks (portion), wfh_request_id,
--   admin_attendance_compose_day_mark, admin_attendance_recompose_register_day,
--   enforce_attendance_portion_capacity, register_present_day_summary_credit, …
-- Those objects were applied from Indus One (not recorded in this repo's
-- schema_migrations). This migration does NOT recreate that engine.
--
-- Gap fixed here: admin_attendance_register_mark_check rejected composed marks
-- P/WFH and WFH/{TYPE} that recompose writes. Also extend normalize so leave
-- paths do not collapse those composites to L.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('indus_one.admin_attendance_recompose_register_day(text, date)') IS NULL THEN
    RAISE EXCEPTION
      'indus_one.admin_attendance_recompose_register_day missing — apply Indus One WFH portion migrations first';
  END IF;
  IF to_regclass('indus_one.wfh_requests') IS NULL
     OR to_regclass('indus_one.wfh_attendance_marks') IS NULL THEN
    RAISE EXCEPTION
      'indus_one WFH tables missing — apply Indus One WFH migrations first';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'admin_attendance_register'
      AND column_name = 'wfh_request_id'
  ) THEN
    RAISE EXCEPTION
      'public.admin_attendance_register.wfh_request_id missing — apply Indus One WFH migrations first';
  END IF;
END $$;

-- Extend mark check (transaction keeps the table constrained at commit).
ALTER TABLE public.admin_attendance_register
  DROP CONSTRAINT IF EXISTS admin_attendance_register_mark_check;

ALTER TABLE public.admin_attendance_register
  ADD CONSTRAINT admin_attendance_register_mark_check CHECK (
    mark IN (
      'P',
      'P(OD)',
      'T',
      'L',
      'WO',
      'NH/PH',
      'HD',
      'WFH',
      'PL',
      'CL',
      'SL',
      'SPLA',
      'SPLB',
      'SPLM',
      'SBEL',
      'CO',
      'PTL',
      'ML',
      'LWP',
      'Left',
      'P/SL',
      'P/CL',
      'P/PL',
      'P/LWP',
      'P/CO',
      'P/SPLA',
      'P/SPLB',
      'P/WFH',
      'LWP/PL',
      'LWP/SL',
      'LWP/CL',
      'WFH/SL',
      'WFH/CL',
      'WFH/PL',
      'WFH/LWP',
      'WFH/CO',
      'WFH/SPLA',
      'WFH/SPLB'
    )
  );

CREATE OR REPLACE FUNCTION indus_one.admin_leave_normalize_register_mark(p_mark text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_mark IS NULL OR btrim(p_mark) = '' THEN 'L'
    WHEN upper(btrim(p_mark)) IN ('NHPH', 'NH/PH') THEN 'NH/PH'
    WHEN upper(btrim(p_mark)) IN ('C/O', 'COMP OFF', 'COMPENSATORY OFF') THEN 'CO'
    WHEN upper(btrim(p_mark)) = 'P (OD)' THEN 'P(OD)'
    WHEN upper(btrim(regexp_replace(p_mark, '\s+', '', 'g'))) IN (
      'P/SL', 'P/CL', 'P/PL', 'P/LWP', 'P/CO', 'P/SPLA', 'P/SPLB', 'P/WFH',
      'LWP/PL', 'LWP/SL', 'LWP/CL',
      'WFH/SL', 'WFH/CL', 'WFH/PL', 'WFH/LWP', 'WFH/CO', 'WFH/SPLA', 'WFH/SPLB'
    ) THEN
      upper(btrim(regexp_replace(p_mark, '\s+', '', 'g')))
    -- Display-only aliases → stored forms
    WHEN upper(btrim(regexp_replace(p_mark, '\s+', '', 'g'))) = 'WFH/P' THEN 'P/WFH'
    WHEN upper(btrim(regexp_replace(p_mark, '\s+', '', 'g'))) ~ '^(SL|CL|PL|LWP|CO|SPLA|SPLB)/WFH$' THEN
      'WFH/' || split_part(upper(btrim(regexp_replace(p_mark, '\s+', '', 'g'))), '/', 1)
    WHEN upper(btrim(p_mark)) IN (
      'P', 'P(OD)', 'T', 'L', 'WO', 'HD', 'WFH',
      'PL', 'CL', 'SL', 'SPLA', 'SPLB', 'SPLM', 'SBEL', 'CO', 'PTL', 'ML', 'LWP', 'LEFT'
    ) THEN
      CASE upper(btrim(p_mark))
        WHEN 'P(OD)' THEN 'P(OD)'
        WHEN 'LEFT' THEN 'Left'
        ELSE upper(btrim(p_mark))
      END
    WHEN upper(btrim(p_mark)) IN ('A', 'ABSENT', 'LEAVE') THEN 'L'
    WHEN upper(btrim(p_mark)) IN ('WEEK OFF', 'WEEKOFF') THEN 'WO'
    WHEN upper(btrim(p_mark)) IN ('HALF DAY', 'HALFDAY') THEN 'HD'
    WHEN upper(btrim(p_mark)) IN ('WORK FROM HOME', 'WFH') THEN 'WFH'
    ELSE 'L'
  END;
$$;

COMMENT ON CONSTRAINT admin_attendance_register_mark_check ON public.admin_attendance_register IS
  'Includes Indus One composed half-day WFH marks P/WFH and WFH/{TYPE}.';

COMMIT;
