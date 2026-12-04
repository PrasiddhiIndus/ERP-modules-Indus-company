/**
 * Indus LMS API — courses, lessons, questions, exams, grading, certificates.
 * Correct answers never leave the server before submission.
 */
import { createClient } from '@supabase/supabase-js';
import * as XLSX from 'xlsx';
import QRCode from 'qrcode';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function sendError(res, err, label = 'request') {
  const status = Number(err?.status) || 500;
  if (status >= 500) console.error(`[lms:${label}]`, err);
  res.status(status).json({ message: err?.message || 'Something went wrong.' });
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function optionIdsEqual(a, b) {
  const aa = [...(a || [])].map(String).sort();
  const bb = [...(b || [])].map(String).sort();
  if (aa.length !== bb.length) return false;
  return aa.every((v, i) => v === bb[i]);
}

function stripAnswer(q) {
  return {
    question_id: q.question_id || q.id,
    stem: q.stem,
    question_type: q.question_type,
    options: (q.options || []).map((o) => ({ id: o.id, text: o.text })),
    marks: Number(q.marks) || 1,
    selected_option_ids: q.selected_option_ids || [],
  };
}

function publicAttempt(row, { includeAnswers = false } = {}) {
  if (!row) return null;
  const questions = Array.isArray(row.questions_snapshot) ? row.questions_snapshot : [];
  return {
    id: row.id,
    exam_id: row.exam_id,
    course_id: row.course_id,
    attempt_number: row.attempt_number,
    status: row.status,
    started_at: row.started_at,
    expires_at: row.expires_at,
    submitted_at: row.submitted_at,
    score: row.score,
    max_score: row.max_score,
    percent: row.percent,
    passed: row.passed,
    questions: questions.map((q) => {
      const base = stripAnswer(q);
      if (includeAnswers && row.status !== 'in_progress') {
        return {
          ...base,
          correct_option_ids: q.correct_option_ids || [],
          is_correct: optionIdsEqual(q.selected_option_ids, q.correct_option_ids),
        };
      }
      return base;
    }),
  };
}

function makeCertNumber() {
  const ts = Date.now().toString(36).toUpperCase();
  const rnd = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `ILMS-${ts}-${rnd}`;
}

function parseQuestionOptions(type, rawOptions, correctRaw) {
  if (type === 'true_false') {
    const options = [
      { id: 'true', text: 'True' },
      { id: 'false', text: 'False' },
    ];
    const correct = String(correctRaw || 'true')
      .trim()
      .toLowerCase();
    const correct_option_ids = [correct === 'false' || correct === '0' || correct === 'no' ? 'false' : 'true'];
    return { options, correct_option_ids };
  }
  let options = [];
  if (Array.isArray(rawOptions)) {
    options = rawOptions.map((o, i) =>
      typeof o === 'string'
        ? { id: `opt_${i + 1}`, text: o }
        : { id: String(o.id || `opt_${i + 1}`), text: String(o.text || '') }
    );
  } else if (typeof rawOptions === 'string') {
    options = rawOptions
      .split('|')
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text, i) => ({ id: `opt_${i + 1}`, text }));
  }
  const correctParts = String(correctRaw || '')
    .split(/[|,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const correct_option_ids = correctParts.map((c) => {
    const byId = options.find((o) => o.id === c || o.id.toLowerCase() === c.toLowerCase());
    if (byId) return byId.id;
    const byText = options.find((o) => o.text.toLowerCase() === c.toLowerCase());
    if (byText) return byText.id;
    const idx = Number(c);
    if (Number.isFinite(idx) && options[idx - 1]) return options[idx - 1].id;
    return c;
  });
  return { options, correct_option_ids };
}

async function buildCertificatePdf({ cert, template, verifyUrl }) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([841.89, 595.28]); // landscape A4
  const { width, height } = page.getSize();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const hex = (h, fallback) => {
    const m = String(h || fallback)
      .replace('#', '')
      .match(/^([0-9a-f]{6})$/i);
    if (!m) return rgb(0.06, 0.46, 0.43);
    const n = parseInt(m[1], 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  };

  const primary = hex(template?.primary_color, '#0f766e');
  const accent = hex(template?.accent_color, '#134e4a');

  page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(0.98, 0.99, 0.98) });
  page.drawRectangle({ x: 24, y: 24, width: width - 48, height: height - 48, borderColor: primary, borderWidth: 3 });
  page.drawRectangle({ x: 36, y: 36, width: width - 72, height: height - 72, borderColor: accent, borderWidth: 1 });

  const title = template?.title_text || 'Certificate of Completion';
  const titleWidth = bold.widthOfTextAtSize(title, 28);
  page.drawText(title, { x: (width - titleWidth) / 2, y: height - 110, size: 28, font: bold, color: primary });

  const subtitle = template?.subtitle_text || 'This is to certify that';
  const subW = font.widthOfTextAtSize(subtitle, 12);
  page.drawText(subtitle, { x: (width - subW) / 2, y: height - 160, size: 12, font, color: rgb(0.3, 0.3, 0.3) });

  const name = String(cert.learner_name || 'Learner');
  const nameW = bold.widthOfTextAtSize(name, 26);
  page.drawText(name, { x: (width - nameW) / 2, y: height - 210, size: 26, font: bold, color: accent });

  const body = template?.body_text || 'has successfully completed the course';
  const bodyW = font.widthOfTextAtSize(body, 12);
  page.drawText(body, { x: (width - bodyW) / 2, y: height - 250, size: 12, font, color: rgb(0.3, 0.3, 0.3) });

  const course = String(cert.course_title || '');
  const courseW = bold.widthOfTextAtSize(course, 18);
  page.drawText(course, { x: (width - courseW) / 2, y: height - 290, size: 18, font: bold, color: primary });

  const marksLine = `Best score: ${Number(cert.best_percent).toFixed(1)}%`;
  const marksW = font.widthOfTextAtSize(marksLine, 14);
  page.drawText(marksLine, { x: (width - marksW) / 2, y: height - 330, size: 14, font, color: rgb(0.2, 0.2, 0.2) });

  const meta = `Certificate No: ${cert.certificate_number}   ·   Issued: ${new Date(cert.updated_at || cert.issued_at).toLocaleDateString()}`;
  const metaW = font.widthOfTextAtSize(meta, 10);
  page.drawText(meta, { x: (width - metaW) / 2, y: 80, size: 10, font, color: rgb(0.4, 0.4, 0.4) });

  if (template?.signatory_name) {
    page.drawText(String(template.signatory_name), { x: 80, y: 120, size: 12, font: bold, color: accent });
    if (template.signatory_title) {
      page.drawText(String(template.signatory_title), { x: 80, y: 104, size: 10, font, color: rgb(0.4, 0.4, 0.4) });
    }
  }

  try {
    const qrPng = await QRCode.toBuffer(verifyUrl, { type: 'png', width: 120, margin: 1 });
    const qrImage = await pdf.embedPng(qrPng);
    page.drawImage(qrImage, { x: width - 160, y: 70, width: 90, height: 90 });
  } catch {
    /* QR optional */
  }

  return Buffer.from(await pdf.save());
}

/**
 * @param {import('express').Express} app
 */
export function registerIndusLmsRoutes(
  app,
  {
    requireAuth,
    requireIndusLmsAdmin,
    requireIndusLmsLearner,
    getSupabaseUrl,
    getServiceKey,
    publicAppOrigin,
  }
) {
  const db = () => {
    const url = getSupabaseUrl();
    const key = getServiceKey();
    if (!url || !key) {
      throw httpError(503, 'LMS API is not configured (missing Supabase service role).');
    }
    return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  };
  const lms = (client) => client.schema('lms');

  async function writeAudit(client, actor, action, entityType, entityId, meta = {}) {
    try {
      await lms(client).from('audit_log').insert({
        actor_user_id: actor,
        action,
        entity_type: entityType,
        entity_id: entityId || null,
        meta,
      });
    } catch {
      /* best-effort */
    }
  }

  async function assertAssigned(client, userId, courseId) {
    const { data, error } = await lms(client)
      .from('course_assignments')
      .select('id, status')
      .eq('course_id', courseId)
      .eq('user_id', userId)
      .neq('status', 'revoked')
      .maybeSingle();
    if (error) throw httpError(500, error.message);
    if (!data) throw httpError(403, 'This course is not assigned to you.');
    return data;
  }

  async function resolveLearnerName(client, userId, profile) {
    if (profile?.employee_code) {
      const { data } = await client
        .from('admin_ifsp_employee_master')
        .select('full_name, employee_code')
        .ilike('employee_code', String(profile.employee_code).trim())
        .limit(1)
        .maybeSingle();
      if (data?.full_name) {
        return { name: data.full_name, employee_code: data.employee_code || profile.employee_code };
      }
    }
    return {
      name: profile?.email || profile?.username || 'Learner',
      employee_code: profile?.employee_code || null,
    };
  }

  async function upsertCertificate(client, { userId, profile, course, bestPercent }) {
    const { name, employee_code } = await resolveLearnerName(client, userId, profile);
    const { data: existing } = await lms(client)
      .from('certificates')
      .select('*')
      .eq('course_id', course.id)
      .eq('user_id', userId)
      .maybeSingle();

    if (existing) {
      if (Number(bestPercent) > Number(existing.best_percent)) {
        const { data, error } = await lms(client)
          .from('certificates')
          .update({
            best_percent: bestPercent,
            learner_name: name,
            employee_code,
            course_title: course.title,
            template_id: course.certificate_template_id,
            version: Number(existing.version || 1) + 1,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
          .select('*')
          .single();
        if (error) throw httpError(500, error.message);
        return data;
      }
      return existing;
    }

    const { data, error } = await lms(client)
      .from('certificates')
      .insert({
        certificate_number: makeCertNumber(),
        course_id: course.id,
        user_id: userId,
        learner_name: name,
        employee_code,
        course_title: course.title,
        best_percent: bestPercent,
        template_id: course.certificate_template_id,
        version: 1,
      })
      .select('*')
      .single();
    if (error) throw httpError(500, error.message);
    return data;
  }

  // -------- Admin: courses --------
  app.get('/api/lms/admin/courses', requireAuth, requireIndusLmsAdmin, async (_req, res) => {
    try {
      const client = db();
      const { data, error } = await lms(client)
        .from('courses')
        .select('*, certificate_templates(id, name, theme_key)')
        .order('updated_at', { ascending: false });
      if (error) throw httpError(500, error.message);
      res.json({ courses: data || [] });
    } catch (err) {
      sendError(res, err, 'admin-courses');
    }
  });

  app.post('/api/lms/admin/courses', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const title = String(body.title || '').trim();
      if (!title) throw httpError(400, 'Title is required.');
      const row = {
        title,
        description: String(body.description || ''),
        cover_object_key: body.cover_object_key || null,
        category: String(body.category || ''),
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
        duration_minutes: body.duration_minutes != null ? Number(body.duration_minutes) : null,
        status: ['draft', 'published', 'archived'].includes(body.status) ? body.status : 'draft',
        certificate_template_id: body.certificate_template_id || null,
        created_by: req.user.id,
      };
      const { data, error } = await lms(client).from('courses').insert(row).select('*').single();
      if (error) throw httpError(500, error.message);
      await writeAudit(client, req.user.id, 'create', 'course', data.id, { title });
      res.status(201).json({ course: data });
    } catch (err) {
      sendError(res, err, 'admin-create-course');
    }
  });

  app.get('/api/lms/admin/courses/:courseId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const courseId = req.params.courseId;
      const { data: course, error } = await lms(client)
        .from('courses')
        .select('*')
        .eq('id', courseId)
        .maybeSingle();
      if (error) throw httpError(500, error.message);
      if (!course) throw httpError(404, 'Course not found.');
      const [lessons, refs, exam, questions, assignments] = await Promise.all([
        lms(client).from('lessons').select('*').eq('course_id', courseId).order('sort_order'),
        lms(client).from('reference_docs').select('*').eq('course_id', courseId).order('created_at', { ascending: false }),
        lms(client).from('exams').select('*').eq('course_id', courseId).maybeSingle(),
        lms(client)
          .from('questions')
          .select('id, topic, difficulty, question_type, stem, options, correct_option_ids, marks, status, reference_doc_id, source_page, created_at')
          .eq('course_id', courseId)
          .order('created_at', { ascending: false }),
        lms(client).from('course_assignments').select('*').eq('course_id', courseId).order('assigned_at', { ascending: false }),
      ]);
      res.json({
        course,
        lessons: lessons.data || [],
        reference_docs: refs.data || [],
        exam: exam.data || null,
        questions: questions.data || [],
        assignments: assignments.data || [],
      });
    } catch (err) {
      sendError(res, err, 'admin-course-detail');
    }
  });

  app.put('/api/lms/admin/courses/:courseId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const patch = {
        updated_at: new Date().toISOString(),
      };
      for (const key of [
        'title',
        'description',
        'cover_object_key',
        'category',
        'tags',
        'duration_minutes',
        'status',
        'certificate_template_id',
      ]) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
      const { data, error } = await lms(client)
        .from('courses')
        .update(patch)
        .eq('id', req.params.courseId)
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      await writeAudit(client, req.user.id, 'update', 'course', data.id, {});
      res.json({ course: data });
    } catch (err) {
      sendError(res, err, 'admin-update-course');
    }
  });

  app.delete('/api/lms/admin/courses/:courseId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const courseId = req.params.courseId;
      const { data, error } = await lms(client).from('courses').delete().eq('id', courseId).select('id').maybeSingle();
      if (error) throw httpError(500, error.message);
      if (!data) throw httpError(404, 'Course not found.');
      await writeAudit(client, req.user.id, 'delete', 'course', courseId, {});
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'admin-delete-course');
    }
  });

  app.post('/api/lms/admin/courses/:courseId/duplicate', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const courseId = req.params.courseId;
      const { data: course } = await lms(client).from('courses').select('*').eq('id', courseId).single();
      if (!course) throw httpError(404, 'Course not found.');
      const { data: copy, error } = await lms(client)
        .from('courses')
        .insert({
          title: `${course.title} (copy)`,
          description: course.description,
          cover_object_key: course.cover_object_key,
          category: course.category,
          tags: course.tags,
          duration_minutes: course.duration_minutes,
          status: 'draft',
          certificate_template_id: course.certificate_template_id,
          created_by: req.user.id,
        })
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      const { data: lessons } = await lms(client).from('lessons').select('*').eq('course_id', courseId);
      if (lessons?.length) {
        await lms(client)
          .from('lessons')
          .insert(
            lessons.map((l) => ({
              course_id: copy.id,
              title: l.title,
              description: l.description,
              lesson_type: l.lesson_type,
              sort_order: l.sort_order,
              is_mandatory: l.is_mandatory,
              allow_download: l.allow_download,
              object_key: l.object_key,
              external_url: l.external_url,
              rich_text: l.rich_text,
              min_view_seconds: l.min_view_seconds,
            }))
          );
      }
      res.status(201).json({ course: copy });
    } catch (err) {
      sendError(res, err, 'admin-duplicate-course');
    }
  });

  // -------- Lessons --------
  app.post('/api/lms/admin/courses/:courseId/lessons', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const title = String(body.title || '').trim();
      const lesson_type = String(body.lesson_type || '').trim();
      if (!title) throw httpError(400, 'Lesson title is required.');
      if (!['pdf', 'video', 'image', 'rich_text'].includes(lesson_type)) {
        throw httpError(400, 'Invalid lesson type.');
      }
      const { data: maxRow } = await lms(client)
        .from('lessons')
        .select('sort_order')
        .eq('course_id', req.params.courseId)
        .order('sort_order', { ascending: false })
        .limit(1)
        .maybeSingle();
      const sort_order = body.sort_order != null ? Number(body.sort_order) : (maxRow?.sort_order ?? -1) + 1;
      const { data, error } = await lms(client)
        .from('lessons')
        .insert({
          course_id: req.params.courseId,
          title,
          description: String(body.description || ''),
          lesson_type,
          sort_order,
          is_mandatory: body.is_mandatory !== false,
          allow_download: Boolean(body.allow_download),
          object_key: body.object_key || null,
          external_url: body.external_url || null,
          rich_text: body.rich_text || null,
          min_view_seconds: Number(body.min_view_seconds) || 0,
        })
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.status(201).json({ lesson: data });
    } catch (err) {
      sendError(res, err, 'admin-create-lesson');
    }
  });

  app.put('/api/lms/admin/lessons/:lessonId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const patch = { updated_at: new Date().toISOString() };
      for (const key of [
        'title',
        'description',
        'lesson_type',
        'sort_order',
        'is_mandatory',
        'allow_download',
        'object_key',
        'external_url',
        'rich_text',
        'min_view_seconds',
      ]) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
      const { data, error } = await lms(client)
        .from('lessons')
        .update(patch)
        .eq('id', req.params.lessonId)
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.json({ lesson: data });
    } catch (err) {
      sendError(res, err, 'admin-update-lesson');
    }
  });

  app.post('/api/lms/admin/courses/:courseId/lessons/reorder', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const orderedIds = Array.isArray(req.body?.lessonIds) ? req.body.lessonIds : [];
      for (let i = 0; i < orderedIds.length; i += 1) {
        await lms(client)
          .from('lessons')
          .update({ sort_order: i, updated_at: new Date().toISOString() })
          .eq('id', orderedIds[i])
          .eq('course_id', req.params.courseId);
      }
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'admin-reorder-lessons');
    }
  });

  app.delete('/api/lms/admin/lessons/:lessonId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const { error } = await lms(client).from('lessons').delete().eq('id', req.params.lessonId);
      if (error) throw httpError(500, error.message);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'admin-delete-lesson');
    }
  });

  // -------- Reference docs --------
  app.post('/api/lms/admin/courses/:courseId/reference-docs', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const title = String(body.title || '').trim();
      const object_key = String(body.object_key || '').trim();
      if (!title || !object_key) throw httpError(400, 'Title and file are required.');
      const { data, error } = await lms(client)
        .from('reference_docs')
        .insert({
          course_id: req.params.courseId,
          title,
          object_key,
          content_type: body.content_type || null,
          file_name: body.file_name || null,
          allow_download: body.allow_download !== false,
          created_by: req.user.id,
        })
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.status(201).json({ reference_doc: data });
    } catch (err) {
      sendError(res, err, 'admin-ref-doc');
    }
  });

  app.delete('/api/lms/admin/reference-docs/:docId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const { error } = await lms(client).from('reference_docs').delete().eq('id', req.params.docId);
      if (error) throw httpError(500, error.message);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'admin-delete-ref');
    }
  });

  // -------- Questions --------
  app.post('/api/lms/admin/courses/:courseId/questions', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const stem = String(body.stem || '').trim();
      const question_type = String(body.question_type || '').trim();
      if (!stem) throw httpError(400, 'Question text is required.');
      if (!['mcq_single', 'mcq_multiple', 'true_false'].includes(question_type)) {
        throw httpError(400, 'Invalid question type.');
      }
      const { options, correct_option_ids } = parseQuestionOptions(
        question_type,
        body.options,
        body.correct_option_ids || body.correct
      );
      if (!correct_option_ids.length) throw httpError(400, 'Correct answer is required.');
      const { data, error } = await lms(client)
        .from('questions')
        .insert({
          course_id: req.params.courseId,
          reference_doc_id: body.reference_doc_id || null,
          topic: String(body.topic || ''),
          difficulty: ['easy', 'medium', 'hard'].includes(body.difficulty) ? body.difficulty : 'medium',
          question_type,
          stem,
          options,
          correct_option_ids,
          marks: Number(body.marks) > 0 ? Number(body.marks) : 1,
          status: ['draft', 'active', 'archived'].includes(body.status) ? body.status : 'active',
          source_page: body.source_page || null,
          created_by: req.user.id,
        })
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.status(201).json({ question: data });
    } catch (err) {
      sendError(res, err, 'admin-create-question');
    }
  });

  app.put('/api/lms/admin/questions/:questionId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const patch = { updated_at: new Date().toISOString() };
      for (const key of [
        'stem',
        'topic',
        'difficulty',
        'question_type',
        'options',
        'correct_option_ids',
        'marks',
        'status',
        'reference_doc_id',
        'source_page',
      ]) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
      if (body.correct !== undefined && body.question_type) {
        const parsed = parseQuestionOptions(body.question_type, body.options, body.correct);
        patch.options = parsed.options;
        patch.correct_option_ids = parsed.correct_option_ids;
      }
      const { data, error } = await lms(client)
        .from('questions')
        .update(patch)
        .eq('id', req.params.questionId)
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.json({ question: data });
    } catch (err) {
      sendError(res, err, 'admin-update-question');
    }
  });

  app.delete('/api/lms/admin/questions/:questionId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const { error } = await lms(client).from('questions').delete().eq('id', req.params.questionId);
      if (error) throw httpError(500, error.message);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'admin-delete-question');
    }
  });

  app.get('/api/lms/admin/questions/import-template', requireAuth, requireIndusLmsAdmin, async (_req, res) => {
    const wb = XLSX.utils.book_new();
    const rows = [
      {
        stem: 'Fire extinguishers should be inspected how often?',
        question_type: 'mcq_single',
        options: 'Monthly|Quarterly|Yearly|Never',
        correct: 'Monthly',
        topic: 'Safety',
        difficulty: 'easy',
        marks: 1,
        status: 'active',
      },
      {
        stem: 'PPE is optional on site',
        question_type: 'true_false',
        options: '',
        correct: 'false',
        topic: 'Safety',
        difficulty: 'easy',
        marks: 1,
        status: 'active',
      },
    ];
    const sheet = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, sheet, 'Questions');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="lms-question-import-template.xlsx"');
    res.send(Buffer.from(buf));
  });

  app.post('/api/lms/admin/courses/:courseId/questions/import', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (!rows.length) throw httpError(400, 'No rows to import.');
      const prepared = [];
      for (const row of rows) {
        const question_type = String(row.question_type || 'mcq_single').trim();
        const stem = String(row.stem || row.question || '').trim();
        if (!stem) continue;
        const { options, correct_option_ids } = parseQuestionOptions(
          question_type,
          row.options,
          row.correct || row.correct_option_ids
        );
        prepared.push({
          course_id: req.params.courseId,
          topic: String(row.topic || ''),
          difficulty: ['easy', 'medium', 'hard'].includes(String(row.difficulty))
            ? String(row.difficulty)
            : 'medium',
          question_type: ['mcq_single', 'mcq_multiple', 'true_false'].includes(question_type)
            ? question_type
            : 'mcq_single',
          stem,
          options,
          correct_option_ids,
          marks: Number(row.marks) > 0 ? Number(row.marks) : 1,
          status: ['draft', 'active', 'archived'].includes(String(row.status)) ? String(row.status) : 'active',
          created_by: req.user.id,
        });
      }
      if (!prepared.length) throw httpError(400, 'No valid questions found in import.');
      const { data, error } = await lms(client).from('questions').insert(prepared).select('id');
      if (error) throw httpError(500, error.message);
      res.status(201).json({ imported: data?.length || 0 });
    } catch (err) {
      sendError(res, err, 'admin-import-questions');
    }
  });

  // -------- Exam settings --------
  app.put('/api/lms/admin/courses/:courseId/exam', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const payload = {
        course_id: req.params.courseId,
        title: String(body.title || 'Final exam'),
        question_count: Math.max(1, Number(body.question_count) || 10),
        time_limit_minutes: Math.max(1, Number(body.time_limit_minutes) || 30),
        pass_percent: Math.min(100, Math.max(0, Number(body.pass_percent) || 70)),
        max_attempts: Math.max(1, Number(body.max_attempts) || 3),
        cooldown_minutes: Math.max(0, Number(body.cooldown_minutes) || 0),
        show_answers_after_submit: Boolean(body.show_answers_after_submit),
        require_mandatory_lessons: body.require_mandatory_lessons !== false,
        available_from: body.available_from || null,
        available_until: body.available_until || null,
        is_active: body.is_active !== false,
        updated_at: new Date().toISOString(),
      };
      const { data: existing } = await lms(client)
        .from('exams')
        .select('id')
        .eq('course_id', req.params.courseId)
        .maybeSingle();
      let data;
      if (existing) {
        const upd = await lms(client).from('exams').update(payload).eq('id', existing.id).select('*').single();
        if (upd.error) throw httpError(500, upd.error.message);
        data = upd.data;
      } else {
        const ins = await lms(client).from('exams').insert(payload).select('*').single();
        if (ins.error) throw httpError(500, ins.error.message);
        data = ins.data;
      }
      res.json({ exam: data });
    } catch (err) {
      sendError(res, err, 'admin-exam');
    }
  });

  // -------- Assignments --------
  app.post('/api/lms/admin/courses/:courseId/assignments', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const userIds = Array.isArray(req.body?.user_ids) ? req.body.user_ids.filter(Boolean) : [];
      if (!userIds.length) throw httpError(400, 'Select at least one user.');
      const due_date = req.body?.due_date || null;
      const rows = [];
      for (const userId of userIds) {
        const { data: profile } = await client
          .from('profiles')
          .select('id, employee_code')
          .eq('id', userId)
          .maybeSingle();
        rows.push({
          course_id: req.params.courseId,
          user_id: userId,
          employee_code: profile?.employee_code || null,
          due_date,
          assigned_by: req.user.id,
          status: 'assigned',
        });
      }
      const { data, error } = await lms(client)
        .from('course_assignments')
        .upsert(rows, { onConflict: 'course_id,user_id' })
        .select('*');
      if (error) throw httpError(500, error.message);
      await writeAudit(client, req.user.id, 'assign', 'course', req.params.courseId, { count: rows.length });
      res.status(201).json({ assignments: data || [] });
    } catch (err) {
      sendError(res, err, 'admin-assign');
    }
  });

  app.get('/api/lms/admin/users', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const q = String(req.query.q || '').trim();
      let query = client
        .from('profiles')
        .select('id, email, username, employee_code, is_active')
        .eq('is_active', true)
        .order('email')
        .limit(50);
      if (q) {
        query = query.or(`email.ilike.%${q}%,employee_code.ilike.%${q}%,username.ilike.%${q}%`);
      }
      const { data, error } = await query;
      if (error) throw httpError(500, error.message);
      res.json({ users: data || [] });
    } catch (err) {
      sendError(res, err, 'admin-users');
    }
  });

  app.delete('/api/lms/admin/assignments/:assignmentId', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const { error } = await lms(client)
        .from('course_assignments')
        .update({ status: 'revoked' })
        .eq('id', req.params.assignmentId);
      if (error) throw httpError(500, error.message);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'admin-revoke-assign');
    }
  });

  // -------- Reports --------
  app.get('/api/lms/admin/courses/:courseId/report', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const courseId = req.params.courseId;
      const { data: assignments } = await lms(client)
        .from('course_assignments')
        .select('*')
        .eq('course_id', courseId)
        .neq('status', 'revoked');
      const { data: attempts } = await lms(client)
        .from('exam_attempts')
        .select('id, user_id, attempt_number, status, percent, passed, score, max_score, submitted_at, started_at')
        .eq('course_id', courseId)
        .order('started_at', { ascending: false });
      const { data: progress } = await lms(client)
        .from('lesson_progress')
        .select('user_id, lesson_id, completed')
        .eq('course_id', courseId);
      const { data: lessons } = await lms(client).from('lessons').select('id').eq('course_id', courseId);
      const lessonCount = lessons?.length || 0;
      const byUser = {};
      for (const a of assignments || []) {
        byUser[a.user_id] = {
          user_id: a.user_id,
          employee_code: a.employee_code,
          due_date: a.due_date,
          status: a.status,
          lessons_completed: 0,
          lesson_count: lessonCount,
          progress_percent: 0,
          attempts: [],
          best_percent: null,
          passed: false,
        };
      }
      for (const p of progress || []) {
        if (!byUser[p.user_id]) continue;
        if (p.completed) byUser[p.user_id].lessons_completed += 1;
      }
      for (const u of Object.values(byUser)) {
        u.progress_percent = lessonCount ? Math.round((u.lessons_completed / lessonCount) * 100) : 0;
      }
      for (const att of attempts || []) {
        if (!byUser[att.user_id]) continue;
        byUser[att.user_id].attempts.push(att);
        if (att.status === 'submitted' && att.percent != null) {
          const best = byUser[att.user_id].best_percent;
          if (best == null || Number(att.percent) > Number(best)) {
            byUser[att.user_id].best_percent = Number(att.percent);
          }
          if (att.passed) byUser[att.user_id].passed = true;
        }
      }
      res.json({ learners: Object.values(byUser) });
    } catch (err) {
      sendError(res, err, 'admin-report');
    }
  });

  // -------- Certificate templates --------
  app.get('/api/lms/admin/certificate-templates', requireAuth, requireIndusLmsAdmin, async (_req, res) => {
    try {
      const client = db();
      const { data, error } = await lms(client)
        .from('certificate_templates')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw httpError(500, error.message);
      res.json({ templates: data || [] });
    } catch (err) {
      sendError(res, err, 'admin-templates');
    }
  });

  app.post('/api/lms/admin/certificate-templates', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const name = String(body.name || '').trim();
      if (!name) throw httpError(400, 'Template name is required.');
      const { data, error } = await lms(client)
        .from('certificate_templates')
        .insert({
          name,
          theme_key: ['classic', 'modern', 'formal'].includes(body.theme_key) ? body.theme_key : 'classic',
          primary_color: body.primary_color || '#0f766e',
          accent_color: body.accent_color || '#134e4a',
          title_text: body.title_text || 'Certificate of Completion',
          subtitle_text: body.subtitle_text || 'This is to certify that',
          body_text: body.body_text || 'has successfully completed the course',
          signatory_name: body.signatory_name || null,
          signatory_title: body.signatory_title || null,
          logo_object_key: body.logo_object_key || null,
          signature_object_key: body.signature_object_key || null,
          created_by: req.user.id,
        })
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.status(201).json({ template: data });
    } catch (err) {
      sendError(res, err, 'admin-create-template');
    }
  });

  app.put('/api/lms/admin/certificate-templates/:id', requireAuth, requireIndusLmsAdmin, async (req, res) => {
    try {
      const client = db();
      const body = req.body || {};
      const patch = { updated_at: new Date().toISOString() };
      for (const key of [
        'name',
        'theme_key',
        'primary_color',
        'accent_color',
        'title_text',
        'subtitle_text',
        'body_text',
        'signatory_name',
        'signatory_title',
        'logo_object_key',
        'signature_object_key',
        'is_active',
      ]) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
      const { data, error } = await lms(client)
        .from('certificate_templates')
        .update(patch)
        .eq('id', req.params.id)
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.json({ template: data });
    } catch (err) {
      sendError(res, err, 'admin-update-template');
    }
  });

  // -------- Learner: my learning --------
  app.get('/api/lms/my/courses', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      const { data: assignments, error } = await lms(client)
        .from('course_assignments')
        .select('*, courses(*)')
        .eq('user_id', req.user.id)
        .neq('status', 'revoked')
        .order('assigned_at', { ascending: false });
      if (error) throw httpError(500, error.message);
      const courseIds = (assignments || []).map((a) => a.course_id);
      let progressByCourse = {};
      let lessonsByCourse = {};
      let bestByCourse = {};
      let certByCourse = {};
      if (courseIds.length) {
        const [{ data: lessons }, { data: progress }, { data: attempts }, { data: certs }] = await Promise.all([
          lms(client).from('lessons').select('id, course_id').in('course_id', courseIds),
          lms(client)
            .from('lesson_progress')
            .select('course_id, lesson_id, completed')
            .eq('user_id', req.user.id)
            .in('course_id', courseIds),
          lms(client)
            .from('exam_attempts')
            .select('course_id, percent, passed, status')
            .eq('user_id', req.user.id)
            .eq('status', 'submitted')
            .in('course_id', courseIds),
          lms(client).from('certificates').select('*').eq('user_id', req.user.id).in('course_id', courseIds),
        ]);
        for (const l of lessons || []) {
          lessonsByCourse[l.course_id] = (lessonsByCourse[l.course_id] || 0) + 1;
        }
        for (const p of progress || []) {
          if (!p.completed) continue;
          progressByCourse[p.course_id] = (progressByCourse[p.course_id] || 0) + 1;
        }
        for (const a of attempts || []) {
          const cur = bestByCourse[a.course_id];
          if (cur == null || Number(a.percent) > Number(cur.percent)) {
            bestByCourse[a.course_id] = { percent: a.percent, passed: a.passed };
          } else if (a.passed) {
            bestByCourse[a.course_id] = { ...cur, passed: true };
          }
        }
        for (const c of certs || []) certByCourse[c.course_id] = c;
      }
      const items = (assignments || [])
        .filter((a) => a.courses && a.courses.status === 'published')
        .map((a) => {
          const total = lessonsByCourse[a.course_id] || 0;
          const done = progressByCourse[a.course_id] || 0;
          return {
            assignment_id: a.id,
            due_date: a.due_date,
            status: a.status,
            course: a.courses,
            progress_percent: total ? Math.round((done / total) * 100) : 0,
            lessons_completed: done,
            lesson_count: total,
            best_exam: bestByCourse[a.course_id] || null,
            certificate: certByCourse[a.course_id] || null,
          };
        });
      res.json({ courses: items });
    } catch (err) {
      sendError(res, err, 'my-courses');
    }
  });

  app.get('/api/lms/my/courses/:courseId', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      await assertAssigned(client, req.user.id, req.params.courseId);
      const { data: course, error } = await lms(client)
        .from('courses')
        .select('*')
        .eq('id', req.params.courseId)
        .eq('status', 'published')
        .maybeSingle();
      if (error) throw httpError(500, error.message);
      if (!course) throw httpError(404, 'Course not found.');
      const [{ data: lessons }, { data: refs }, { data: exam }, { data: progress }, { data: attempts }, { data: cert }] =
        await Promise.all([
          lms(client).from('lessons').select('*').eq('course_id', course.id).order('sort_order'),
          lms(client).from('reference_docs').select('*').eq('course_id', course.id),
          lms(client).from('exams').select('*').eq('course_id', course.id).eq('is_active', true).maybeSingle(),
          lms(client).from('lesson_progress').select('*').eq('user_id', req.user.id).eq('course_id', course.id),
          lms(client)
            .from('exam_attempts')
            .select('id, attempt_number, status, percent, passed, score, max_score, started_at, submitted_at, expires_at')
            .eq('user_id', req.user.id)
            .eq('course_id', course.id)
            .order('attempt_number', { ascending: false }),
          lms(client)
            .from('certificates')
            .select('*')
            .eq('user_id', req.user.id)
            .eq('course_id', course.id)
            .maybeSingle(),
        ]);
      // Never include exam question answers here
      const safeExam = exam
        ? {
            id: exam.id,
            title: exam.title,
            question_count: exam.question_count,
            time_limit_minutes: exam.time_limit_minutes,
            pass_percent: exam.pass_percent,
            max_attempts: exam.max_attempts,
            cooldown_minutes: exam.cooldown_minutes,
            show_answers_after_submit: exam.show_answers_after_submit,
            require_mandatory_lessons: exam.require_mandatory_lessons,
            available_from: exam.available_from,
            available_until: exam.available_until,
          }
        : null;
      res.json({
        course,
        lessons: lessons || [],
        reference_docs: refs || [],
        exam: safeExam,
        progress: progress || [],
        attempts: attempts || [],
        certificate: cert || null,
      });
    } catch (err) {
      sendError(res, err, 'my-course-detail');
    }
  });

  app.post('/api/lms/my/lessons/:lessonId/progress', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      const { data: lesson } = await lms(client).from('lessons').select('*').eq('id', req.params.lessonId).maybeSingle();
      if (!lesson) throw httpError(404, 'Lesson not found.');
      await assertAssigned(client, req.user.id, lesson.course_id);
      const body = req.body || {};
      const completed = Boolean(body.completed);
      const patch = {
        user_id: req.user.id,
        lesson_id: lesson.id,
        course_id: lesson.course_id,
        completed,
        completed_at: completed ? new Date().toISOString() : null,
        video_position_seconds: Number(body.video_position_seconds) || 0,
        view_seconds: Number(body.view_seconds) || 0,
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await lms(client)
        .from('lesson_progress')
        .upsert(patch, { onConflict: 'user_id,lesson_id' })
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      await lms(client)
        .from('course_assignments')
        .update({ status: 'in_progress' })
        .eq('course_id', lesson.course_id)
        .eq('user_id', req.user.id)
        .eq('status', 'assigned');
      res.json({ progress: data });
    } catch (err) {
      sendError(res, err, 'lesson-progress');
    }
  });

  // -------- Exams (learner) --------
  app.post('/api/lms/my/exams/:examId/start', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      const { data: exam } = await lms(client).from('exams').select('*').eq('id', req.params.examId).maybeSingle();
      if (!exam || !exam.is_active) throw httpError(404, 'Exam not found.');
      await assertAssigned(client, req.user.id, exam.course_id);

      const now = new Date();
      if (exam.available_from && now < new Date(exam.available_from)) {
        throw httpError(400, 'This exam is not available yet.');
      }
      if (exam.available_until && now > new Date(exam.available_until)) {
        throw httpError(400, 'This exam is no longer available.');
      }

      if (exam.require_mandatory_lessons) {
        const { data: mandatory } = await lms(client)
          .from('lessons')
          .select('id')
          .eq('course_id', exam.course_id)
          .eq('is_mandatory', true);
        const { data: done } = await lms(client)
          .from('lesson_progress')
          .select('lesson_id')
          .eq('user_id', req.user.id)
          .eq('course_id', exam.course_id)
          .eq('completed', true);
        const doneSet = new Set((done || []).map((d) => d.lesson_id));
        const incomplete = (mandatory || []).filter((l) => !doneSet.has(l.id));
        if (incomplete.length) {
          throw httpError(400, 'Complete all mandatory lessons before starting the exam.');
        }
      }

      const { data: prior } = await lms(client)
        .from('exam_attempts')
        .select('*')
        .eq('exam_id', exam.id)
        .eq('user_id', req.user.id)
        .order('attempt_number', { ascending: false });

      const inProgress = (prior || []).find((a) => a.status === 'in_progress');
      if (inProgress) {
        if (new Date(inProgress.expires_at) < now) {
          await lms(client)
            .from('exam_attempts')
            .update({ status: 'expired', submitted_at: now.toISOString() })
            .eq('id', inProgress.id);
        } else {
          return res.json({ attempt: publicAttempt(inProgress) });
        }
      }

      const submitted = (prior || []).filter((a) => a.status === 'submitted' || a.status === 'expired');
      if (submitted.length >= exam.max_attempts) {
        throw httpError(400, 'Maximum attempts reached.');
      }
      if (exam.cooldown_minutes > 0 && submitted.length) {
        const last = submitted[0];
        const lastAt = new Date(last.submitted_at || last.started_at);
        const unlock = new Date(lastAt.getTime() + exam.cooldown_minutes * 60_000);
        if (now < unlock) {
          throw httpError(400, `Please wait until ${unlock.toISOString()} before retrying.`);
        }
      }

      const { data: bank } = await lms(client)
        .from('questions')
        .select('*')
        .eq('course_id', exam.course_id)
        .eq('status', 'active');
      if (!bank?.length) throw httpError(400, 'No active questions in the bank.');
      const drawn = shuffle(bank).slice(0, Math.min(exam.question_count, bank.length));
      const snapshot = drawn.map((q) => ({
        question_id: q.id,
        stem: q.stem,
        question_type: q.question_type,
        options: shuffle(Array.isArray(q.options) ? q.options : []),
        correct_option_ids: q.correct_option_ids || [],
        marks: Number(q.marks) || 1,
        selected_option_ids: [],
      }));

      const attempt_number = submitted.length + 1;
      const expires_at = new Date(now.getTime() + exam.time_limit_minutes * 60_000).toISOString();
      const { data: attempt, error } = await lms(client)
        .from('exam_attempts')
        .insert({
          exam_id: exam.id,
          course_id: exam.course_id,
          user_id: req.user.id,
          attempt_number,
          status: 'in_progress',
          started_at: now.toISOString(),
          expires_at,
          questions_snapshot: snapshot,
        })
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);
      res.status(201).json({ attempt: publicAttempt(attempt) });
    } catch (err) {
      sendError(res, err, 'exam-start');
    }
  });

  app.post('/api/lms/my/attempts/:attemptId/answers', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      const { data: attempt } = await lms(client)
        .from('exam_attempts')
        .select('*')
        .eq('id', req.params.attemptId)
        .eq('user_id', req.user.id)
        .maybeSingle();
      if (!attempt) throw httpError(404, 'Attempt not found.');
      if (attempt.status !== 'in_progress') throw httpError(400, 'Attempt is closed.');
      if (new Date(attempt.expires_at) < new Date()) {
        await lms(client)
          .from('exam_attempts')
          .update({ status: 'expired', submitted_at: new Date().toISOString() })
          .eq('id', attempt.id);
        throw httpError(400, 'Time is up for this attempt.');
      }
      const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
      const snap = Array.isArray(attempt.questions_snapshot) ? [...attempt.questions_snapshot] : [];
      for (const ans of answers) {
        const idx = snap.findIndex((q) => q.question_id === ans.question_id);
        if (idx < 0) continue;
        snap[idx] = {
          ...snap[idx],
          selected_option_ids: Array.isArray(ans.selected_option_ids)
            ? ans.selected_option_ids.map(String)
            : [],
        };
      }
      const { error } = await lms(client)
        .from('exam_attempts')
        .update({ questions_snapshot: snap })
        .eq('id', attempt.id);
      if (error) throw httpError(500, error.message);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'exam-autosave');
    }
  });

  app.post('/api/lms/my/attempts/:attemptId/submit', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      const { data: attempt } = await lms(client)
        .from('exam_attempts')
        .select('*')
        .eq('id', req.params.attemptId)
        .eq('user_id', req.user.id)
        .maybeSingle();
      if (!attempt) throw httpError(404, 'Attempt not found.');
      if (attempt.status !== 'in_progress') throw httpError(400, 'Attempt already submitted.');

      const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
      let snap = Array.isArray(attempt.questions_snapshot) ? [...attempt.questions_snapshot] : [];
      for (const ans of answers) {
        const idx = snap.findIndex((q) => q.question_id === ans.question_id);
        if (idx < 0) continue;
        snap[idx] = {
          ...snap[idx],
          selected_option_ids: Array.isArray(ans.selected_option_ids)
            ? ans.selected_option_ids.map(String)
            : [],
        };
      }

      let score = 0;
      let maxScore = 0;
      for (const q of snap) {
        const marks = Number(q.marks) || 1;
        maxScore += marks;
        if (optionIdsEqual(q.selected_option_ids, q.correct_option_ids)) score += marks;
      }
      const percent = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : 0;

      const { data: exam } = await lms(client).from('exams').select('*').eq('id', attempt.exam_id).single();
      const passed = percent >= Number(exam.pass_percent);

      const { data: graded, error } = await lms(client)
        .from('exam_attempts')
        .update({
          questions_snapshot: snap,
          status: 'submitted',
          submitted_at: new Date().toISOString(),
          score,
          max_score: maxScore,
          percent,
          passed,
        })
        .eq('id', attempt.id)
        .select('*')
        .single();
      if (error) throw httpError(500, error.message);

      let certificate = null;
      if (passed) {
        const { data: course } = await lms(client).from('courses').select('*').eq('id', attempt.course_id).single();
        const { data: allAttempts } = await lms(client)
          .from('exam_attempts')
          .select('percent, passed')
          .eq('user_id', req.user.id)
          .eq('course_id', attempt.course_id)
          .eq('status', 'submitted');
        const best = Math.max(...(allAttempts || []).map((a) => Number(a.percent) || 0), percent);
        certificate = await upsertCertificate(client, {
          userId: req.user.id,
          profile: req.profile,
          course,
          bestPercent: best,
        });
        await lms(client)
          .from('course_assignments')
          .update({ status: 'completed' })
          .eq('course_id', attempt.course_id)
          .eq('user_id', req.user.id);
      }

      res.json({
        attempt: publicAttempt(graded, { includeAnswers: Boolean(exam.show_answers_after_submit) }),
        certificate,
      });
    } catch (err) {
      sendError(res, err, 'exam-submit');
    }
  });

  app.get('/api/lms/my/attempts/:attemptId', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      const { data: attempt } = await lms(client)
        .from('exam_attempts')
        .select('*')
        .eq('id', req.params.attemptId)
        .eq('user_id', req.user.id)
        .maybeSingle();
      if (!attempt) throw httpError(404, 'Attempt not found.');
      let includeAnswers = false;
      if (attempt.status !== 'in_progress') {
        const { data: exam } = await lms(client).from('exams').select('show_answers_after_submit').eq('id', attempt.exam_id).maybeSingle();
        includeAnswers = Boolean(exam?.show_answers_after_submit);
      }
      res.json({ attempt: publicAttempt(attempt, { includeAnswers }) });
    } catch (err) {
      sendError(res, err, 'exam-get-attempt');
    }
  });

  // -------- Certificates --------
  app.get('/api/lms/my/certificates/:courseId/pdf', requireAuth, requireIndusLmsLearner, async (req, res) => {
    try {
      const client = db();
      const { data: cert } = await lms(client)
        .from('certificates')
        .select('*')
        .eq('user_id', req.user.id)
        .eq('course_id', req.params.courseId)
        .maybeSingle();
      if (!cert) throw httpError(404, 'Certificate not found. Pass the exam first.');
      let template = null;
      if (cert.template_id) {
        const { data } = await lms(client).from('certificate_templates').select('*').eq('id', cert.template_id).maybeSingle();
        template = data;
      }
      if (!template) {
        const { data } = await lms(client)
          .from('certificate_templates')
          .select('*')
          .eq('is_active', true)
          .order('created_at')
          .limit(1)
          .maybeSingle();
        template = data;
      }
      const origin =
        (typeof publicAppOrigin === 'function' ? publicAppOrigin() : publicAppOrigin) ||
        `${req.protocol}://${req.get('host')}`;
      const verifyUrl = `${String(origin).replace(/\/$/, '')}/verify-certificate/${encodeURIComponent(cert.certificate_number)}`;
      const pdf = await buildCertificatePdf({ cert, template, verifyUrl });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="certificate-${cert.certificate_number}.pdf"`
      );
      res.send(pdf);
    } catch (err) {
      sendError(res, err, 'cert-pdf');
    }
  });

  app.get('/api/lms/certificates/verify/:number', async (req, res) => {
    try {
      const client = db();
      const number = String(req.params.number || '').trim();
      const { data: cert, error } = await lms(client)
        .from('certificates')
        .select('certificate_number, learner_name, employee_code, course_title, best_percent, issued_at, updated_at, version')
        .eq('certificate_number', number)
        .maybeSingle();
      if (error) throw httpError(500, error.message);
      if (!cert) throw httpError(404, 'Certificate not found.');
      res.json({ valid: true, certificate: cert });
    } catch (err) {
      sendError(res, err, 'cert-verify');
    }
  });
}
