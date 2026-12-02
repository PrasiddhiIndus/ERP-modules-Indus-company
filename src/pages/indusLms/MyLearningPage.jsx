import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  DenseTable,
  EmptyState,
  InlineAlert,
  KpiTile,
  PageShell,
  SectionCard,
  StatusChip,
} from '../../components/erpUi';
import { lmsLearner } from './lmsApi';
import { MY_LEARNING } from './lmsAccess';

export default function MyLearningPage() {
  const [courses, setCourses] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const data = await lmsLearner.myCourses();
        setCourses(data.courses || []);
      } catch (err) {
        setError(err.message || 'Could not load your courses.');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const overdue = courses.filter((c) => c.due_date && new Date(c.due_date) < new Date() && !c.best_exam?.passed)
    .length;
  const completed = courses.filter((c) => c.best_exam?.passed || c.progress_percent >= 100).length;

  return (
    <PageShell>
      <div className="mb-4">
        <h1 className="type-page-title text-ink">My Learning</h1>
        <p className="type-meta text-ink-secondary mt-1">Courses assigned to you, progress, exams and certificates.</p>
      </div>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <KpiTile label="Assigned" value={String(courses.length)} />
        <KpiTile label="Completed / passed" value={String(completed)} />
        <KpiTile label="Overdue" value={String(overdue)} />
      </div>

      <SectionCard title="Assigned courses">
        {loading ? (
          <p className="text-sm text-ink-secondary p-3">Loading…</p>
        ) : courses.length === 0 ? (
          <EmptyState title="Nothing assigned yet" message="When a course is assigned to you, it will appear here." />
        ) : (
          <DenseTable
            columns={[
              {
                key: 'course',
                label: 'Course',
                render: (row) => (
                  <Link className="text-accent font-medium hover:underline" to={`${MY_LEARNING}/${row._courseId}`}>
                    {row.course}
                  </Link>
                ),
              },
              {
                key: 'progress',
                label: 'Progress',
                render: (row) => (
                  <div className="flex items-center gap-2">
                    <div className="h-2 w-24 rounded bg-surface-sunken overflow-hidden">
                      <div className="h-full bg-accent" style={{ width: `${row._progressPercent}%` }} />
                    </div>
                    <span className="text-xs">{row._progressPercent}%</span>
                  </div>
                ),
              },
              { key: 'due', label: 'Due' },
              {
                key: 'exam',
                label: 'Best exam',
                render: (row) =>
                  row._bestExam ? (
                    <StatusChip
                      label={`${row._bestExam.percent}% ${row._bestExam.passed ? 'pass' : 'fail'}`}
                      severity={row._bestExam.passed ? 'info' : 'warning'}
                    />
                  ) : (
                    '—'
                  ),
              },
              { key: 'cert', label: 'Certificate' },
            ]}
            rows={courses.map((c) => ({
              id: c.course.id,
              _courseId: c.course.id,
              course: c.course.title,
              _progressPercent: c.progress_percent,
              due: c.due_date || '—',
              _bestExam: c.best_exam,
              cert: c.certificate ? c.certificate.certificate_number : '—',
            }))}
          />
        )}
      </SectionCard>
    </PageShell>
  );
}
