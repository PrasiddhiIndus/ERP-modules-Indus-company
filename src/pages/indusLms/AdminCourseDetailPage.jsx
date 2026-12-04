import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import * as XLSX from 'xlsx';
import {
  DenseTable,
  EmptyState,
  FormField,
  InlineAlert,
  Modal,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  TinyInput,
  TinySelect,
} from '../../components/erpUi';
import { useAuth } from '../../contexts/AuthContext';
import { canOpenLmsAdmin, LMS_BASE, MY_LEARNING } from './lmsAccess';
import { lmsAdmin } from './lmsApi';
import { uploadLmsFileToR2 } from './lmsR2';
import CourseStudioPage from './CourseStudioPage';
import { isStudioCourseId } from './lmsStudioStore';

const TABS = ['Overview', 'Lessons', 'Reference docs', 'Question bank', 'Exam', 'Assign', 'Report'];

export default function AdminCourseDetailPage() {
  const { courseId } = useParams();
  if (isStudioCourseId(courseId)) return <CourseStudioPage />;
  return <ApiAdminCourseDetail />;
}

function ApiAdminCourseDetail() {
  const { courseId } = useParams();
  const { userProfile } = useAuth();
  const [tab, setTab] = useState('Overview');
  const [payload, setPayload] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploadPct, setUploadPct] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const [detail, tmpl] = await Promise.all([lmsAdmin.getCourse(courseId), lmsAdmin.listTemplates()]);
      setPayload(detail);
      setTemplates(tmpl.templates || []);
    } catch (err) {
      setError(err.message || 'Could not load course.');
    }
  }, [courseId]);

  useEffect(() => {
    if (!canOpenLmsAdmin(userProfile)) return;
    load();
  }, [load, userProfile]);

  const course = payload?.course;

  if (!canOpenLmsAdmin(userProfile)) return <Navigate to={MY_LEARNING} replace />;

  const saveCourse = async (patch) => {
    setSaving(true);
    try {
      await lmsAdmin.updateCourse(courseId, patch);
      await load();
    } catch (err) {
      setError(err.message || 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  if (!payload && !error) return <p className="text-sm text-ink-secondary">Loading…</p>;
  if (!course) return <InlineAlert tone="error">{error || 'Course not found.'}</InlineAlert>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Link to={LMS_BASE} className="text-xs text-accent hover:underline">
            ← All courses
          </Link>
          <h2 className="text-lg font-semibold text-ink mt-1">{course.title}</h2>
        </div>
        <div className="flex gap-2">
          <TinySelect
            value={course.status}
            onChange={(e) => saveCourse({ status: e.target.value })}
            disabled={saving}
          >
            <option value="draft">Draft</option>
            <option value="published">Published</option>
            <option value="archived">Archived</option>
          </TinySelect>
        </div>
      </div>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      {uploadPct != null ? <InlineAlert tone="info">Uploading… {uploadPct}%</InlineAlert> : null}

      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`h-8 px-3 rounded-md text-sm border ${
              tab === t ? 'bg-accent text-white border-accent' : 'bg-surface border-border text-ink-secondary'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'Overview' && (
        <OverviewTab course={course} templates={templates} onSave={saveCourse} saving={saving} />
      )}
      {tab === 'Lessons' && (
        <LessonsTab
          courseId={courseId}
          lessons={payload.lessons || []}
          onReload={load}
          setError={setError}
          setUploadPct={setUploadPct}
        />
      )}
      {tab === 'Reference docs' && (
        <RefsTab
          courseId={courseId}
          docs={payload.reference_docs || []}
          onReload={load}
          setError={setError}
          setUploadPct={setUploadPct}
        />
      )}
      {tab === 'Question bank' && (
        <QuestionsTab
          courseId={courseId}
          questions={payload.questions || []}
          docs={payload.reference_docs || []}
          onReload={load}
          setError={setError}
        />
      )}
      {tab === 'Exam' && (
        <ExamTab courseId={courseId} exam={payload.exam} onReload={load} setError={setError} />
      )}
      {tab === 'Assign' && (
        <AssignTab
          courseId={courseId}
          assignments={payload.assignments || []}
          onReload={load}
          setError={setError}
        />
      )}
      {tab === 'Report' && <ReportTab courseId={courseId} setError={setError} />}
    </div>
  );
}

function OverviewTab({ course, templates, onSave, saving }) {
  const [form, setForm] = useState({
    title: course.title,
    description: course.description || '',
    category: course.category || '',
    duration_minutes: course.duration_minutes || '',
    certificate_template_id: course.certificate_template_id || '',
  });
  useEffect(() => {
    setForm({
      title: course.title,
      description: course.description || '',
      category: course.category || '',
      duration_minutes: course.duration_minutes || '',
      certificate_template_id: course.certificate_template_id || '',
    });
  }, [course]);

  return (
    <SectionCard title="Course details">
      <div className="grid gap-3 md:grid-cols-2">
        <FormField label="Title">
          <TinyInput value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </FormField>
        <FormField label="Category">
          <TinyInput value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
        </FormField>
        <FormField label="Duration (minutes)">
          <TinyInput
            type="number"
            value={form.duration_minutes}
            onChange={(e) => setForm({ ...form, duration_minutes: e.target.value })}
          />
        </FormField>
        <FormField label="Certificate theme">
          <TinySelect
            value={form.certificate_template_id}
            onChange={(e) => setForm({ ...form, certificate_template_id: e.target.value })}
          >
            <option value="">Default</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.theme_key})
              </option>
            ))}
          </TinySelect>
        </FormField>
        <div className="md:col-span-2">
          <FormField label="Description">
            <textarea
              className="w-full min-h-[90px] rounded-md border border-border bg-surface px-3 py-2 text-sm"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </FormField>
        </div>
      </div>
      <p className="mt-2 text-xs text-ink-muted">
        Certificate PDFs inject learner name, course title, and best % only — theme colours and signatory come from the
        selected template.
      </p>
      <div className="mt-3">
        <PrimaryButton
          type="button"
          disabled={saving}
          onClick={() =>
            onSave({
              ...form,
              duration_minutes: form.duration_minutes === '' ? null : Number(form.duration_minutes),
              certificate_template_id: form.certificate_template_id || null,
            })
          }
        >
          Save
        </PrimaryButton>
      </div>
    </SectionCard>
  );
}

function LessonsTab({ courseId, lessons, onReload, setError, setUploadPct }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    title: '',
    lesson_type: 'pdf',
    is_mandatory: true,
    allow_download: false,
    external_url: '',
    rich_text: '',
    min_view_seconds: 0,
  });
  const [file, setFile] = useState(null);

  const create = async () => {
    try {
      let object_key = null;
      if (file && ['pdf', 'video', 'image'].includes(form.lesson_type)) {
        setUploadPct(0);
        const up = await uploadLmsFileToR2({
          file,
          courseId,
          kind: 'lessons',
          onProgress: setUploadPct,
        });
        object_key = up.objectKey;
        setUploadPct(null);
      }
      await lmsAdmin.createLesson(courseId, {
        ...form,
        object_key,
        external_url: form.external_url || null,
        rich_text: form.rich_text || null,
        min_view_seconds: Number(form.min_view_seconds) || 0,
      });
      setOpen(false);
      setFile(null);
      await onReload();
    } catch (err) {
      setUploadPct(null);
      setError(err.message || 'Could not add lesson.');
    }
  };

  const move = async (index, dir) => {
    const ordered = [...lessons].sort((a, b) => a.sort_order - b.sort_order);
    const j = index + dir;
    if (j < 0 || j >= ordered.length) return;
    const tmp = ordered[index];
    ordered[index] = ordered[j];
    ordered[j] = tmp;
    try {
      await lmsAdmin.reorderLessons(
        courseId,
        ordered.map((l) => l.id)
      );
      await onReload();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <SectionCard
      title="Lessons"
      right={
        <PrimaryButton type="button" onClick={() => setOpen(true)}>
          Add lesson
        </PrimaryButton>
      }
    >
      {lessons.length === 0 ? (
        <EmptyState title="No lessons" message="Add PDF, video, image, or text lessons." />
      ) : (
        <DenseTable
          columns={[
            { key: 'order', label: '#' },
            { key: 'title', label: 'Title' },
            { key: 'type', label: 'Type' },
            { key: 'mandatory', label: 'Mandatory' },
            {
              key: 'actions',
              label: '',
              render: (row) => (
                <div className="flex gap-1">
                  <SecondaryButton type="button" onClick={() => move(row._sortIndex, -1)}>
                    ↑
                  </SecondaryButton>
                  <SecondaryButton type="button" onClick={() => move(row._sortIndex, 1)}>
                    ↓
                  </SecondaryButton>
                  <SecondaryButton
                    type="button"
                    onClick={async () => {
                      await lmsAdmin.deleteLesson(row.id);
                      await onReload();
                    }}
                  >
                    Delete
                  </SecondaryButton>
                </div>
              ),
            },
          ]}
          rows={[...lessons]
            .sort((a, b) => a.sort_order - b.sort_order)
            .map((l, i) => ({
              id: l.id,
              _sortIndex: i,
              order: i + 1,
              title: l.title,
              type: l.lesson_type,
              mandatory: l.is_mandatory ? 'Yes' : 'Optional',
            }))}
        />
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Add lesson">
        <div className="space-y-3">
          <FormField label="Title">
            <TinyInput value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </FormField>
          <FormField label="Type">
            <TinySelect value={form.lesson_type} onChange={(e) => setForm({ ...form, lesson_type: e.target.value })}>
              <option value="pdf">PDF</option>
              <option value="video">Video (MP4 upload or YouTube/Vimeo URL)</option>
              <option value="image">Image</option>
              <option value="rich_text">Rich text</option>
            </TinySelect>
          </FormField>
          {['pdf', 'video', 'image'].includes(form.lesson_type) ? (
            <FormField label="File upload">
              <input type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            </FormField>
          ) : null}
          {form.lesson_type === 'video' ? (
            <FormField label="Or external URL (YouTube / Vimeo / MP4 link)">
              <TinyInput
                value={form.external_url}
                onChange={(e) => setForm({ ...form, external_url: e.target.value })}
              />
            </FormField>
          ) : null}
          {form.lesson_type === 'rich_text' ? (
            <FormField label="Content">
              <textarea
                className="w-full min-h-[100px] rounded-md border border-border px-3 py-2 text-sm"
                value={form.rich_text}
                onChange={(e) => setForm({ ...form, rich_text: e.target.value })}
              />
            </FormField>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.is_mandatory}
              onChange={(e) => setForm({ ...form, is_mandatory: e.target.checked })}
            />
            Mandatory
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.allow_download}
              onChange={(e) => setForm({ ...form, allow_download: e.target.checked })}
            />
            Allow download
          </label>
          <div className="flex justify-end gap-2">
            <SecondaryButton type="button" onClick={() => setOpen(false)}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="button" disabled={!form.title.trim()} onClick={create}>
              Add
            </PrimaryButton>
          </div>
        </div>
      </Modal>
    </SectionCard>
  );
}

function RefsTab({ courseId, docs, onReload, setError, setUploadPct }) {
  const [title, setTitle] = useState('');
  const [file, setFile] = useState(null);

  const add = async () => {
    if (!title.trim() || !file) return;
    try {
      setUploadPct(0);
      const up = await uploadLmsFileToR2({ file, courseId, kind: 'reference', onProgress: setUploadPct });
      setUploadPct(null);
      await lmsAdmin.addReferenceDoc(courseId, {
        title: title.trim(),
        object_key: up.objectKey,
        content_type: up.contentType,
        file_name: file.name,
      });
      setTitle('');
      setFile(null);
      await onReload();
    } catch (err) {
      setUploadPct(null);
      setError(err.message);
    }
  };

  return (
    <SectionCard title="Reference documents">
      <div className="flex flex-wrap gap-2 mb-3 items-end">
        <FormField label="Title">
          <TinyInput value={title} onChange={(e) => setTitle(e.target.value)} />
        </FormField>
        <FormField label="File (PDF/DOCX)">
          <input type="file" accept=".pdf,.doc,.docx" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </FormField>
        <PrimaryButton type="button" onClick={add} disabled={!title.trim() || !file}>
          Upload
        </PrimaryButton>
      </div>
      {docs.length === 0 ? (
        <EmptyState title="No reference docs" />
      ) : (
        <DenseTable
          columns={[
            { key: 'title', label: 'Title' },
            { key: 'file', label: 'File' },
            {
              key: 'actions',
              label: '',
              render: (row) => (
                <SecondaryButton
                  type="button"
                  onClick={async () => {
                    await lmsAdmin.deleteReferenceDoc(row.id);
                    await onReload();
                  }}
                >
                  Delete
                </SecondaryButton>
              ),
            },
          ]}
          rows={docs.map((d) => ({
            id: d.id,
            title: d.title,
            file: d.file_name || d.object_key,
          }))}
        />
      )}
    </SectionCard>
  );
}

function QuestionsTab({ courseId, questions, docs, onReload, setError }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    stem: '',
    question_type: 'mcq_single',
    optionsText: 'Option A|Option B|Option C|Option D',
    correct: 'Option A',
    topic: '',
    difficulty: 'medium',
    marks: 1,
    reference_doc_id: '',
    status: 'active',
  });

  const create = async () => {
    try {
      await lmsAdmin.createQuestion(courseId, {
        stem: form.stem,
        question_type: form.question_type,
        options: form.question_type === 'true_false' ? undefined : form.optionsText,
        correct: form.correct,
        topic: form.topic,
        difficulty: form.difficulty,
        marks: Number(form.marks) || 1,
        reference_doc_id: form.reference_doc_id || null,
        status: form.status,
      });
      setOpen(false);
      await onReload();
    } catch (err) {
      setError(err.message);
    }
  };

  const downloadTemplate = async () => {
    const blob = await lmsAdmin.downloadImportTemplate();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lms-question-import-template.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  };

  const onImportFile = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf);
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet);
      const result = await lmsAdmin.importQuestions(courseId, rows);
      await onReload();
      alert(`Imported ${result.imported} questions.`);
    } catch (err) {
      setError(err.message);
    } finally {
      e.target.value = '';
    }
  };

  return (
    <SectionCard
      title="Question bank"
      right={
        <div className="flex flex-wrap gap-2">
          <SecondaryButton type="button" onClick={downloadTemplate}>
            Excel template
          </SecondaryButton>
          <label className="inline-flex h-9 items-center px-3 rounded-md border border-border text-sm cursor-pointer bg-surface">
            Import Excel/CSV
            <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={onImportFile} />
          </label>
          <PrimaryButton type="button" onClick={() => setOpen(true)}>
            Add question
          </PrimaryButton>
        </div>
      }
    >
      <p className="text-xs text-ink-muted mb-3">
        Correct answers stay on the server — learners never receive them before submit.
      </p>
      {questions.length === 0 ? (
        <EmptyState title="No questions" message="Add manually or import from Excel." />
      ) : (
        <DenseTable
          columns={[
            {
              key: 'stem',
              label: 'Question',
              render: (row) => <span className="line-clamp-2 max-w-md">{row.stem}</span>,
            },
            { key: 'type', label: 'Type' },
            { key: 'diff', label: 'Difficulty' },
            { key: 'marks', label: 'Marks' },
            { key: 'status', label: 'Status' },
            {
              key: 'actions',
              label: '',
              render: (row) => (
                <SecondaryButton
                  type="button"
                  onClick={async () => {
                    await lmsAdmin.deleteQuestion(row.id);
                    await onReload();
                  }}
                >
                  Delete
                </SecondaryButton>
              ),
            },
          ]}
          rows={questions.map((q) => ({
            id: q.id,
            stem: q.stem,
            type: q.question_type,
            diff: q.difficulty,
            marks: q.marks,
            status: q.status,
          }))}
        />
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Add question">
        <div className="space-y-3">
          <FormField label="Question">
            <textarea
              className="w-full min-h-[70px] rounded-md border border-border px-3 py-2 text-sm"
              value={form.stem}
              onChange={(e) => setForm({ ...form, stem: e.target.value })}
            />
          </FormField>
          <FormField label="Type">
            <TinySelect
              value={form.question_type}
              onChange={(e) => setForm({ ...form, question_type: e.target.value })}
            >
              <option value="mcq_single">MCQ (single)</option>
              <option value="mcq_multiple">MCQ (multiple)</option>
              <option value="true_false">True / False</option>
            </TinySelect>
          </FormField>
          {form.question_type !== 'true_false' ? (
            <FormField label="Options (pipe-separated)">
              <TinyInput
                value={form.optionsText}
                onChange={(e) => setForm({ ...form, optionsText: e.target.value })}
              />
            </FormField>
          ) : null}
          <FormField label="Correct answer (text, True/False, or option index)">
            <TinyInput value={form.correct} onChange={(e) => setForm({ ...form, correct: e.target.value })} />
          </FormField>
          <div className="grid grid-cols-2 gap-2">
            <FormField label="Topic">
              <TinyInput value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />
            </FormField>
            <FormField label="Difficulty">
              <TinySelect value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value })}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </TinySelect>
            </FormField>
            <FormField label="Marks">
              <TinyInput
                type="number"
                value={form.marks}
                onChange={(e) => setForm({ ...form, marks: e.target.value })}
              />
            </FormField>
            <FormField label="Source document">
              <TinySelect
                value={form.reference_doc_id}
                onChange={(e) => setForm({ ...form, reference_doc_id: e.target.value })}
              >
                <option value="">None</option>
                {docs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </TinySelect>
            </FormField>
          </div>
          <div className="flex justify-end gap-2">
            <SecondaryButton type="button" onClick={() => setOpen(false)}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="button" disabled={!form.stem.trim()} onClick={create}>
              Save
            </PrimaryButton>
          </div>
        </div>
      </Modal>
    </SectionCard>
  );
}

function ExamTab({ courseId, exam, onReload, setError }) {
  const [form, setForm] = useState({
    title: exam?.title || 'Final exam',
    question_count: exam?.question_count || 10,
    time_limit_minutes: exam?.time_limit_minutes || 30,
    pass_percent: exam?.pass_percent || 70,
    max_attempts: exam?.max_attempts || 3,
    cooldown_minutes: exam?.cooldown_minutes || 0,
    show_answers_after_submit: Boolean(exam?.show_answers_after_submit),
    require_mandatory_lessons: exam?.require_mandatory_lessons !== false,
    is_active: exam?.is_active !== false,
  });

  useEffect(() => {
    if (!exam) return;
    setForm({
      title: exam.title || 'Final exam',
      question_count: exam.question_count,
      time_limit_minutes: exam.time_limit_minutes,
      pass_percent: exam.pass_percent,
      max_attempts: exam.max_attempts,
      cooldown_minutes: exam.cooldown_minutes || 0,
      show_answers_after_submit: Boolean(exam.show_answers_after_submit),
      require_mandatory_lessons: exam.require_mandatory_lessons !== false,
      is_active: exam.is_active !== false,
    });
  }, [exam]);

  const save = async () => {
    try {
      await lmsAdmin.saveExam(courseId, form);
      await onReload();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <SectionCard title="Exam settings">
      <p className="text-xs text-ink-muted mb-3">
        Each attempt draws a fresh random set from the course question bank.
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        <FormField label="Title">
          <TinyInput value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </FormField>
        <FormField label="Number of questions">
          <TinyInput
            type="number"
            value={form.question_count}
            onChange={(e) => setForm({ ...form, question_count: e.target.value })}
          />
        </FormField>
        <FormField label="Time limit (minutes)">
          <TinyInput
            type="number"
            value={form.time_limit_minutes}
            onChange={(e) => setForm({ ...form, time_limit_minutes: e.target.value })}
          />
        </FormField>
        <FormField label="Pass %">
          <TinyInput
            type="number"
            value={form.pass_percent}
            onChange={(e) => setForm({ ...form, pass_percent: e.target.value })}
          />
        </FormField>
        <FormField label="Max attempts">
          <TinyInput
            type="number"
            value={form.max_attempts}
            onChange={(e) => setForm({ ...form, max_attempts: e.target.value })}
          />
        </FormField>
        <FormField label="Cooldown (minutes)">
          <TinyInput
            type="number"
            value={form.cooldown_minutes}
            onChange={(e) => setForm({ ...form, cooldown_minutes: e.target.value })}
          />
        </FormField>
      </div>
      <div className="mt-3 space-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.require_mandatory_lessons}
            onChange={(e) => setForm({ ...form, require_mandatory_lessons: e.target.checked })}
          />
          Require mandatory lessons before exam
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.show_answers_after_submit}
            onChange={(e) => setForm({ ...form, show_answers_after_submit: e.target.checked })}
          />
          Show correct answers after submission
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.is_active}
            onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
          />
          Exam active
        </label>
      </div>
      <div className="mt-3">
        <PrimaryButton type="button" onClick={save}>
          Save exam
        </PrimaryButton>
      </div>
    </SectionCard>
  );
}

function AssignTab({ courseId, assignments, onReload, setError }) {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState([]);
  const [selected, setSelected] = useState([]);
  const [due, setDue] = useState('');

  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const data = await lmsAdmin.searchUsers(q);
        setUsers(data.users || []);
      } catch (err) {
        setError(err.message);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q, setError]);

  const assign = async () => {
    if (!selected.length) return;
    try {
      await lmsAdmin.assignUsers(courseId, { user_ids: selected, due_date: due || null });
      setSelected([]);
      await onReload();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <SectionCard title="Assignments">
      <div className="grid gap-3 md:grid-cols-2 mb-4">
        <FormField label="Search users">
          <TinyInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Email or employee code" />
        </FormField>
        <FormField label="Due date (optional)">
          <TinyInput type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </FormField>
      </div>
      <div className="max-h-48 overflow-auto border border-border rounded-md mb-3">
        {users.map((u) => (
          <label key={u.id} className="flex items-center gap-2 px-3 py-2 text-sm border-b border-border last:border-0">
            <input
              type="checkbox"
              checked={selected.includes(u.id)}
              onChange={(e) =>
                setSelected((prev) => (e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)))
              }
            />
            <span>
              {u.email || u.username} {u.employee_code ? `(${u.employee_code})` : ''}
            </span>
          </label>
        ))}
      </div>
      <PrimaryButton type="button" onClick={assign} disabled={!selected.length}>
        Assign selected ({selected.length})
      </PrimaryButton>

      <h3 className="mt-6 mb-2 text-sm font-semibold">Currently assigned</h3>
      {assignments.filter((a) => a.status !== 'revoked').length === 0 ? (
        <EmptyState title="No assignments" />
      ) : (
        <DenseTable
          columns={[
            { key: 'user', label: 'User' },
            { key: 'due', label: 'Due' },
            { key: 'status', label: 'Status' },
            {
              key: 'actions',
              label: '',
              render: (row) => (
                <SecondaryButton
                  type="button"
                  onClick={async () => {
                    await lmsAdmin.revokeAssignment(row.id);
                    await onReload();
                  }}
                >
                  Revoke
                </SecondaryButton>
              ),
            },
          ]}
          rows={assignments
            .filter((a) => a.status !== 'revoked')
            .map((a) => ({
              id: a.id,
              user: a.employee_code || a.user_id,
              due: a.due_date || '—',
              status: a.status,
            }))}
        />
      )}
    </SectionCard>
  );
}

function ReportTab({ courseId, setError }) {
  const [learners, setLearners] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const data = await lmsAdmin.report(courseId);
        setLearners(data.learners || []);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [courseId, setError]);

  const exportCsv = () => {
    const rows = learners.map((l) => ({
      user_id: l.user_id,
      employee_code: l.employee_code,
      progress_percent: l.progress_percent,
      best_percent: l.best_percent,
      passed: l.passed,
      attempts: l.attempts?.length || 0,
      due_date: l.due_date,
      status: l.status,
    }));
    const sheet = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'Report');
    XLSX.writeFile(wb, `lms-report-${courseId}.xlsx`);
  };

  if (loading) return <p className="text-sm text-ink-secondary">Loading report…</p>;

  return (
    <SectionCard
      title="Learner progress"
      right={
        <SecondaryButton type="button" onClick={exportCsv}>
          Export Excel
        </SecondaryButton>
      }
    >
      <DenseTable
        columns={[
          { key: 'user', label: 'Learner' },
          { key: 'progress', label: 'Progress' },
          { key: 'best', label: 'Best %' },
          { key: 'passed', label: 'Passed' },
          {
            key: 'attempts',
            label: 'Attempts',
            render: (row) => (
              <span title={row._attemptsTitle}>{row.attempts}</span>
            ),
          },
        ]}
        rows={learners.map((l) => ({
          id: l.user_id,
          user: l.employee_code || l.user_id,
          progress: `${l.progress_percent}%`,
          best: l.best_percent != null ? `${l.best_percent}%` : '—',
          passed: l.passed ? 'Yes' : 'No',
          attempts: l.attempts?.length || 0,
          _attemptsTitle: JSON.stringify(l.attempts || []),
        }))}
      />
    </SectionCard>
  );
}
