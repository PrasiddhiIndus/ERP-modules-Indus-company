import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Plus, Copy, Trash2 } from 'lucide-react';
import {
  DenseTable,
  EmptyState,
  InlineAlert,
  Modal,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  StatusChip,
  TinyInput,
  FormField,
} from '../../components/erpUi';
import { useAuth } from '../../contexts/AuthContext';
import { canOpenLmsAdmin, LMS_BASE, MY_LEARNING } from './lmsAccess';
import { lmsAdmin } from './lmsApi';
import {
  createStudioCourse,
  deleteStudioCourse,
  DEMO_COURSE_ID,
  lessonCount,
  restoreSampleCourse,
  useStudioSnapshot,
} from './lmsStudioStore';

function formatDay(value) {
  if (!value) return '—';
  const [year, month, day] = String(value).split('-');
  if (!year || !month || !day) return value;
  return `${day}-${month}-${year}`;
}

function blankModule() {
  return { key: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, title: '', description: '' };
}

export default function AdminCoursesPage() {
  const { userProfile } = useAuth();
  const navigate = useNavigate();
  const studio = useStudioSnapshot();
  const [remote, setRemote] = useState([]);
  const [loading, setLoading] = useState(true);
  const [serverNote, setServerNote] = useState('');
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    title: '',
    start_date: '',
    end_date: '',
    description: '',
    modules: [],
  });

  const loadRemote = async () => {
    setLoading(true);
    try {
      const data = await lmsAdmin.listCourses();
      setRemote(data.courses || []);
      setServerNote('');
    } catch {
      setRemote([]);
      setServerNote('Courses saved on the server could not be loaded. Courses on this browser are ready.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!canOpenLmsAdmin(userProfile)) return;
    loadRemote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile?.id]);

  if (!canOpenLmsAdmin(userProfile)) {
    return <Navigate to={MY_LEARNING} replace />;
  }

  const openCreate = () => {
    setForm({ title: '', start_date: '', end_date: '', description: '', modules: [] });
    setShowCreate(true);
  };

  const create = () => {
    const title = form.title.trim();
    if (!title) return;
    if (form.start_date && form.end_date && form.end_date < form.start_date) {
      setError('End date must be on or after the starting date.');
      return;
    }
    setSaving(true);
    try {
      const course = createStudioCourse(form);
      setShowCreate(false);
      navigate(`${LMS_BASE}/courses/${course.id}`);
    } catch (err) {
      setError(err.message || 'Could not create the course.');
    } finally {
      setSaving(false);
    }
  };

  const removeStudio = (course) => {
    if (!window.confirm(`Delete “${course.title}”? Lessons and progress on this browser will be removed.`)) return;
    deleteStudioCourse(course.id);
  };

  const removeRemote = async (course) => {
    if (!window.confirm(`Delete “${course.title}”?`)) return;
    try {
      await lmsAdmin.deleteCourse(course.id);
      await loadRemote();
    } catch (err) {
      setError(err.message || 'Could not delete that course.');
    }
  };

  const duplicate = async (id) => {
    try {
      const { course } = await lmsAdmin.duplicateCourse(id);
      await loadRemote();
      window.location.assign(`${LMS_BASE}/courses/${course.id}`);
    } catch (err) {
      setError(err.message || 'Duplicate failed.');
    }
  };

  const studioRows = studio.courses.map((course) => ({
    id: course.id,
    source: 'studio',
    title: course.title,
    sample: course.sample,
    schedule: `${formatDay(course.start_date)} – ${formatDay(course.end_date)}`,
    modules: course.modules?.length ? String(course.modules.length) : 'On the course',
    lessons: String(lessonCount(course)),
    status: course.sample ? 'Sample' : 'Ready',
    raw: course,
  }));

  const remoteRows = remote.map((course) => ({
    id: course.id,
    source: 'server',
    title: course.title,
    sample: false,
    schedule: '—',
    modules: '—',
    lessons: '—',
    status: course.status,
    raw: course,
  }));

  const rows = [...studioRows, ...remoteRows];
  const sampleMissing = !studio.courses.some((course) => course.id === DEMO_COURSE_ID);

  const columns = [
    {
      key: 'title',
      label: 'Course',
      render: (row) => (
        <Link className="text-accent font-medium hover:underline" to={`${LMS_BASE}/courses/${row.id}`}>
          {row.title}
        </Link>
      ),
    },
    { key: 'schedule', label: 'Schedule' },
    { key: 'modules', label: 'Modules' },
    { key: 'lessons', label: 'Lesson files' },
    {
      key: 'status',
      label: 'Status',
      render: (row) => (
        <StatusChip
          label={row.status}
          severity={row.status === 'published' || row.status === 'Ready' || row.status === 'Sample' ? 'info' : 'warning'}
        />
      ),
    },
    {
      key: 'actions',
      label: '',
      render: (row) => (
        <div className="flex gap-1">
          {row.source === 'server' ? (
            <SecondaryButton type="button" onClick={() => duplicate(row.id)} title="Duplicate">
              <Copy className="w-3.5 h-3.5" />
            </SecondaryButton>
          ) : null}
          <SecondaryButton
            type="button"
            title="Delete"
            onClick={() => (row.source === 'studio' ? removeStudio(row.raw) : removeRemote(row.raw))}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </SecondaryButton>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      {serverNote ? <InlineAlert tone="warning">{serverNote}</InlineAlert> : null}
      <SectionCard
        title="Courses"
        right={
          <div className="flex gap-2">
            {sampleMissing ? (
              <SecondaryButton type="button" onClick={() => restoreSampleCourse()}>
                Restore sample course
              </SecondaryButton>
            ) : null}
            <PrimaryButton type="button" icon={Plus} onClick={openCreate}>
              New course
            </PrimaryButton>
          </div>
        }
      >
        <p className="text-xs text-ink-muted mb-3">
          Create a course with its dates, description, and module topics. Open a course to upload the lesson PDF or image and the questions for each topic.
        </p>
        {rows.length === 0 && loading ? (
          <p className="text-sm text-ink-secondary p-4">Loading…</p>
        ) : rows.length === 0 ? (
          <EmptyState title="No courses yet" message="Create a course, or restore the sample, to start the learning demo." />
        ) : (
          <DenseTable columns={columns} rows={rows} />
        )}
      </SectionCard>

      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        title="New course"
        widthClass="max-w-2xl"
        footer={
          <div className="flex justify-end gap-2 w-full">
            <SecondaryButton type="button" onClick={() => setShowCreate(false)}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="button" disabled={saving || !form.title.trim()} onClick={create}>
              {saving ? 'Creating…' : 'Create course'}
            </PrimaryButton>
          </div>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2">
            <FormField label="Course name" required>
              <TinyInput
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g. Site safety induction"
              />
            </FormField>
          </div>
          <FormField label="Starting date">
            <TinyInput
              type="date"
              value={form.start_date}
              onChange={(e) => setForm({ ...form, start_date: e.target.value })}
            />
          </FormField>
          <FormField label="End date">
            <TinyInput type="date" value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} />
          </FormField>
          <div className="md:col-span-2">
            <FormField label="Description">
              <textarea
                className="w-full min-h-[80px] rounded-md border border-border bg-surface px-3 py-2 text-sm"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="What this course is for"
              />
            </FormField>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-ink">Modules</p>
            <p className="text-[11px] text-ink-muted">Subtitle of the topic, and what the learner should learn. Leave this empty to upload lessons on the course itself.</p>
          </div>
          <SecondaryButton type="button" onClick={() => setForm({ ...form, modules: [...form.modules, blankModule()] })}>
            Add module
          </SecondaryButton>
        </div>

        <div className="mt-3 space-y-3">
          {form.modules.map((mod, index) => (
            <div key={mod.key} className="rounded-md border border-border p-3 grid gap-2 md:grid-cols-2">
              <FormField label={`Module ${index + 1} subtitle`}>
                <TinyInput
                  value={mod.title}
                  placeholder="e.g. Personal protective equipment"
                  onChange={(e) =>
                    setForm({
                      ...form,
                      modules: form.modules.map((item) => (item.key === mod.key ? { ...item, title: e.target.value } : item)),
                    })
                  }
                />
              </FormField>
              <FormField label="What this topic teaches">
                <TinyInput
                  value={mod.description}
                  placeholder="Short description of the topic"
                  onChange={(e) =>
                    setForm({
                      ...form,
                      modules: form.modules.map((item) =>
                        item.key === mod.key ? { ...item, description: e.target.value } : item
                      ),
                    })
                  }
                />
              </FormField>
              <div className="md:col-span-2">
                <SecondaryButton
                  type="button"
                  onClick={() => setForm({ ...form, modules: form.modules.filter((item) => item.key !== mod.key) })}
                >
                  Remove
                </SecondaryButton>
              </div>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
