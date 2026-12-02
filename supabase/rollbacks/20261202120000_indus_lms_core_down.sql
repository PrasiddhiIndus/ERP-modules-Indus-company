-- Rollback Indus LMS core (drops only lms schema objects introduced by the up migration).

DROP TABLE IF EXISTS lms.audit_log CASCADE;
DROP TABLE IF EXISTS lms.certificates CASCADE;
DROP TABLE IF EXISTS lms.exam_attempts CASCADE;
DROP TABLE IF EXISTS lms.lesson_progress CASCADE;
DROP TABLE IF EXISTS lms.course_assignments CASCADE;
DROP TABLE IF EXISTS lms.exams CASCADE;
DROP TABLE IF EXISTS lms.questions CASCADE;
DROP TABLE IF EXISTS lms.reference_docs CASCADE;
DROP TABLE IF EXISTS lms.lessons CASCADE;
DROP TABLE IF EXISTS lms.courses CASCADE;
DROP TABLE IF EXISTS lms.certificate_templates CASCADE;

DROP SCHEMA IF EXISTS lms CASCADE;
