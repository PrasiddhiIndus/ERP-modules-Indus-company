-- Indus LMS core schema (greenfield under existing Indus LMS module shell).
-- All writes go through Express (service_role). RLS limits direct PostgREST access.
--
-- After applying: expose schema `lms` in Supabase Dashboard → Project Settings → API
-- → "Exposed schemas" (same as `indus_one`), then reload the API.

CREATE SCHEMA IF NOT EXISTS lms;
GRANT USAGE ON SCHEMA lms TO authenticated, service_role;
GRANT ALL ON SCHEMA lms TO service_role;

-- ---------------------------------------------------------------------------
-- Certificate templates (theme per course; dynamic fields: name, course, marks)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.certificate_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  theme_key text NOT NULL DEFAULT 'classic'
    CHECK (theme_key IN ('classic', 'modern', 'formal')),
  primary_color text NOT NULL DEFAULT '#0f766e',
  accent_color text NOT NULL DEFAULT '#134e4a',
  title_text text NOT NULL DEFAULT 'Certificate of Completion',
  subtitle_text text NOT NULL DEFAULT 'This is to certify that',
  body_text text NOT NULL DEFAULT 'has successfully completed the course',
  signatory_name text,
  signatory_title text,
  logo_object_key text,
  signature_object_key text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE lms.certificate_templates IS
  'Certificate themes. Learner name, course title, and best % are injected at render time.';

-- ---------------------------------------------------------------------------
-- Courses
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  cover_object_key text,
  category text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}'::text[],
  duration_minutes integer,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'archived')),
  certificate_template_id uuid REFERENCES lms.certificate_templates(id) ON DELETE SET NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lms_courses_status ON lms.courses (status);

-- ---------------------------------------------------------------------------
-- Lessons (ordered content under a course)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  lesson_type text NOT NULL
    CHECK (lesson_type IN ('pdf', 'video', 'image', 'rich_text')),
  sort_order integer NOT NULL DEFAULT 0,
  is_mandatory boolean NOT NULL DEFAULT true,
  allow_download boolean NOT NULL DEFAULT false,
  -- pdf/image/video file on R2, or rich_text body / external video URL
  object_key text,
  external_url text,
  rich_text text,
  min_view_seconds integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lms_lessons_course ON lms.lessons (course_id, sort_order);

-- ---------------------------------------------------------------------------
-- Reference documents
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.reference_docs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  title text NOT NULL,
  object_key text NOT NULL,
  content_type text,
  file_name text,
  allow_download boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lms_reference_docs_course ON lms.reference_docs (course_id);

-- ---------------------------------------------------------------------------
-- Question bank
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  reference_doc_id uuid REFERENCES lms.reference_docs(id) ON DELETE SET NULL,
  topic text NOT NULL DEFAULT '',
  difficulty text NOT NULL DEFAULT 'medium'
    CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question_type text NOT NULL
    CHECK (question_type IN ('mcq_single', 'mcq_multiple', 'true_false')),
  stem text NOT NULL,
  -- options: [{ id, text }] ; correct_option_ids never returned to learners pre-submit
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  correct_option_ids text[] NOT NULL DEFAULT '{}'::text[],
  marks numeric(8,2) NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('draft', 'active', 'archived')),
  source_page text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lms_questions_course ON lms.questions (course_id, status);
CREATE INDEX IF NOT EXISTS idx_lms_questions_doc ON lms.questions (reference_doc_id);

-- ---------------------------------------------------------------------------
-- Exams (one active exam config per course for v1)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.exams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Final exam',
  question_count integer NOT NULL DEFAULT 10 CHECK (question_count > 0),
  time_limit_minutes integer NOT NULL DEFAULT 30 CHECK (time_limit_minutes > 0),
  pass_percent numeric(5,2) NOT NULL DEFAULT 70 CHECK (pass_percent >= 0 AND pass_percent <= 100),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  cooldown_minutes integer NOT NULL DEFAULT 0 CHECK (cooldown_minutes >= 0),
  show_answers_after_submit boolean NOT NULL DEFAULT false,
  require_mandatory_lessons boolean NOT NULL DEFAULT true,
  available_from timestamptz,
  available_until timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (course_id)
);

-- ---------------------------------------------------------------------------
-- Assignments
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.course_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  employee_code text,
  due_date date,
  assigned_by uuid,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'assigned'
    CHECK (status IN ('assigned', 'in_progress', 'completed', 'revoked')),
  UNIQUE (course_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_lms_assignments_user ON lms.course_assignments (user_id);
CREATE INDEX IF NOT EXISTS idx_lms_assignments_course ON lms.course_assignments (course_id);

-- ---------------------------------------------------------------------------
-- Lesson progress
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.lesson_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  lesson_id uuid NOT NULL REFERENCES lms.lessons(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  completed boolean NOT NULL DEFAULT false,
  completed_at timestamptz,
  video_position_seconds numeric(10,2) NOT NULL DEFAULT 0,
  view_seconds numeric(10,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_lms_lesson_progress_user_course
  ON lms.lesson_progress (user_id, course_id);

-- ---------------------------------------------------------------------------
-- Exam attempts (question snapshot includes correct answers server-side only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.exam_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES lms.exams(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'submitted', 'expired')),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  submitted_at timestamptz,
  -- snapshot: [{ question_id, stem, type, options:[{id,text}], correct_option_ids, marks, selected_option_ids }]
  questions_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  score numeric(10,2),
  max_score numeric(10,2),
  percent numeric(5,2),
  passed boolean,
  UNIQUE (exam_id, user_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS idx_lms_exam_attempts_user ON lms.exam_attempts (user_id, course_id);

-- ---------------------------------------------------------------------------
-- Certificates (stable number; best % / date update on better retake)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  certificate_number text NOT NULL UNIQUE,
  course_id uuid NOT NULL REFERENCES lms.courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  learner_name text NOT NULL,
  employee_code text,
  course_title text NOT NULL,
  best_percent numeric(5,2) NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  template_id uuid REFERENCES lms.certificate_templates(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (course_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_lms_certificates_number ON lms.certificates (certificate_number);

-- ---------------------------------------------------------------------------
-- Admin audit log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lms.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA lms TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA lms TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA lms GRANT SELECT ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA lms GRANT ALL ON TABLES TO service_role;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE lms.certificate_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.reference_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.course_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.lesson_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.exam_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE lms.audit_log ENABLE ROW LEVEL SECURITY;

-- service_role bypasses RLS; authenticated gets own-row / assigned-content reads only.

DROP POLICY IF EXISTS lms_assignments_select_own ON lms.course_assignments;
CREATE POLICY lms_assignments_select_own ON lms.course_assignments
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS lms_courses_select_assigned ON lms.courses;
CREATE POLICY lms_courses_select_assigned ON lms.courses
  FOR SELECT TO authenticated
  USING (
    status = 'published'
    AND EXISTS (
      SELECT 1 FROM lms.course_assignments a
      WHERE a.course_id = courses.id
        AND a.user_id = auth.uid()
        AND a.status <> 'revoked'
    )
  );

DROP POLICY IF EXISTS lms_lessons_select_assigned ON lms.lessons;
CREATE POLICY lms_lessons_select_assigned ON lms.lessons
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM lms.course_assignments a
      JOIN lms.courses c ON c.id = a.course_id
      WHERE a.course_id = lessons.course_id
        AND a.user_id = auth.uid()
        AND a.status <> 'revoked'
        AND c.status = 'published'
    )
  );

DROP POLICY IF EXISTS lms_refs_select_assigned ON lms.reference_docs;
CREATE POLICY lms_refs_select_assigned ON lms.reference_docs
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM lms.course_assignments a
      JOIN lms.courses c ON c.id = a.course_id
      WHERE a.course_id = reference_docs.course_id
        AND a.user_id = auth.uid()
        AND a.status <> 'revoked'
        AND c.status = 'published'
    )
  );

-- Learners must NOT read questions via PostgREST (answers live on the row).
-- No SELECT policy for authenticated on lms.questions.

DROP POLICY IF EXISTS lms_exams_select_assigned ON lms.exams;
CREATE POLICY lms_exams_select_assigned ON lms.exams
  FOR SELECT TO authenticated
  USING (
    is_active = true
    AND EXISTS (
      SELECT 1 FROM lms.course_assignments a
      JOIN lms.courses c ON c.id = a.course_id
      WHERE a.course_id = exams.course_id
        AND a.user_id = auth.uid()
        AND a.status <> 'revoked'
        AND c.status = 'published'
    )
  );

DROP POLICY IF EXISTS lms_progress_select_own ON lms.lesson_progress;
CREATE POLICY lms_progress_select_own ON lms.lesson_progress
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS lms_progress_upsert_own ON lms.lesson_progress;
CREATE POLICY lms_progress_upsert_own ON lms.lesson_progress
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Attempts: learners may SELECT own rows but Express strips correct answers for in-progress.
-- To harden against PostgREST, revoke SELECT on exam_attempts from authenticated and serve via API only.
REVOKE ALL ON lms.exam_attempts FROM authenticated;
REVOKE ALL ON lms.questions FROM authenticated;
REVOKE ALL ON lms.audit_log FROM authenticated;

DROP POLICY IF EXISTS lms_certs_select_own ON lms.certificates;
CREATE POLICY lms_certs_select_own ON lms.certificates
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS lms_templates_select_active ON lms.certificate_templates;
CREATE POLICY lms_templates_select_active ON lms.certificate_templates
  FOR SELECT TO authenticated
  USING (is_active = true);

-- Seed one default certificate template
INSERT INTO lms.certificate_templates (name, theme_key, title_text)
SELECT 'Classic Teal', 'classic', 'Certificate of Completion'
WHERE NOT EXISTS (SELECT 1 FROM lms.certificate_templates LIMIT 1);
