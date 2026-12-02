import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Plus, Copy } from 'lucide-react';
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

export default function AdminCoursesPage() {
  const { userProfile } = useAuth();
  const [courses, setCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await lmsAdmin.listCourses();
      setCourses(data.courses || []);
    } catch (err) {
      setError(err.message || 'Could not load courses.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!canOpenLmsAdmin(userProfile)) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile?.id]);

  if (!canOpenLmsAdmin(userProfile)) {
    return <Navigate to={MY_LEARNING} replace />;
  }

  const create = async () => {
    if (!title.trim()) return;
    setSaving(true);
    try {
      const { course } = await lmsAdmin.createCourse({ title: title.trim(), status: 'draft' });
      setShowCreate(false);
      setTitle('');
      window.location.assign(`${LMS_BASE}/courses/${course.id}`);
    } catch (err) {
      setError(err.message || 'Create failed.');
    } finally {
      setSaving(false);
    }
  };

  const duplicate = async (id) => {
    try {
      const { course } = await lmsAdmin.duplicateCourse(id);
      await load();
      window.location.assign(`${LMS_BASE}/courses/${course.id}`);
    } catch (err) {
      setError(err.message || 'Duplicate failed.');
    }
  };

  const columns = [
    {
      key: 'title',
      label: 'Course',
      render: (c) => (
        <Link className="text-accent font-medium hover:underline" to={`${LMS_BASE}/courses/${c.id}`}>
          {c.title}
        </Link>
      ),
    },
    { key: 'category', label: 'Category', render: (c) => c.category || '—' },
    {
      key: 'status',
      label: 'Status',
      render: (c) => (
        <StatusChip
          label={c.status}
          severity={c.status === 'published' ? 'info' : c.status === 'archived' ? 'neutral' : 'warning'}
        />
      ),
    },
    {
      key: 'actions',
      label: '',
      render: (c) => (
        <SecondaryButton type="button" onClick={() => duplicate(c.id)} title="Duplicate">
          <Copy className="w-3.5 h-3.5" />
        </SecondaryButton>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      <SectionCard
        title="Courses"
        right={
          <PrimaryButton type="button" icon={Plus} onClick={() => setShowCreate(true)}>
            New course
          </PrimaryButton>
        }
      >
        <p className="text-xs text-ink-muted mb-3">Create and publish training courses.</p>
        {loading ? (
          <p className="text-sm text-ink-secondary p-4">Loading…</p>
        ) : courses.length === 0 ? (
          <EmptyState title="No courses yet" message="Create your first course to get started." />
        ) : (
          <DenseTable columns={columns} rows={courses} />
        )}
      </SectionCard>

      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        title="New course"
        footer={
          <div className="flex justify-end gap-2 w-full">
            <SecondaryButton type="button" onClick={() => setShowCreate(false)}>
              Cancel
            </SecondaryButton>
            <PrimaryButton type="button" disabled={saving || !title.trim()} onClick={create}>
              {saving ? 'Creating…' : 'Create'}
            </PrimaryButton>
          </div>
        }
      >
        <FormField label="Title">
          <TinyInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Fire safety induction" />
        </FormField>
      </Modal>
    </div>
  );
}
