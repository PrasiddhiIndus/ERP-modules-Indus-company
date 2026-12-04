import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  EmptyState,
  InlineAlert,
  KpiTile,
  PageShell,
  StatusChip,
} from '../../components/erpUi';
import { lmsLearner } from './lmsApi';
import { MY_LEARNING } from './lmsAccess';
import { learningSteps, useStudioSnapshot } from './lmsStudioStore';

function formatDay(value) {
  if (!value) return '';
  const [year, month, day] = String(value).split('-');
  if (!year || !month || !day) return value;
  return `${day}-${month}-${year}`;
}

function studioCard(course, progress) {
  const steps = learningSteps(course);
  const index = progress?.stepIndex || 0;
  let label = 'Not started';
  let severity = 'neutral';
  if (progress?.certificate) {
    label = 'Certified';
    severity = 'info';
  } else if (progress?.examResult && !progress.examResult.passed) {
    label = 'Exam not passed';
    severity = 'warning';
  } else if (progress?.examPhase === 'running' || index > 0) {
    label = steps[index]?.label || 'In progress';
    severity = 'warning';
  }
  const start = formatDay(course.start_date);
  const end = formatDay(course.end_date);
  return {
    id: course.id,
    title: course.title,
    description: course.description,
    schedule: start || end ? `${start || '—'} – ${end || '—'}` : course.modules?.length ? `${course.modules.length} modules` : 'Course',
    label,
    severity,
  };
}

export default function MyLearningPage() {
  const studio = useStudioSnapshot();
  const [courses, setCourses] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const data = await lmsLearner.myCourses();
        setCourses(data.courses || []);
      } catch (err) {
        setError(err.message || 'Assigned courses could not be loaded.');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const studioCards = studio.courses.map((course) => studioCard(course, studio.progress[course.id]));
  const assignedCards = courses.map((row) => ({
    id: row.course.id,
    title: row.course.title,
    description: row.course.description || '',
    schedule: row.due_date ? `Due ${row.due_date}` : 'Assigned',
    label: row.certificate ? 'Certified' : row.best_exam?.passed ? 'Passed' : `${row.progress_percent || 0}%`,
    severity: row.certificate || row.best_exam?.passed ? 'info' : 'neutral',
  }));
  const cards = [...studioCards, ...assignedCards];
  const certified = cards.filter((card) => card.label === 'Certified' || card.label === 'Passed').length;

  return (
    <PageShell>
      <div className="mb-4">
        <h1 className="type-page-title text-ink">My Learning</h1>
        <p className="type-meta text-ink-secondary mt-1">
          Open a course, read each module, answer its questions, then sit the certification exam.
        </p>
      </div>

      {error ? (
        <InlineAlert tone="warning">
          Assigned courses could not be loaded. Courses on this browser are still here.
        </InlineAlert>
      ) : null}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <KpiTile label="Courses" value={String(cards.length)} />
        <KpiTile label="Certified" value={String(certified)} />
        <KpiTile label="Assigned from the server" value={loading ? '…' : String(assignedCards.length)} />
      </div>

      {cards.length === 0 && !loading ? (
        <EmptyState title="No courses yet" message="When a course is ready, its name will show here." />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {cards.map((card) => (
            <Link
              key={card.id}
              to={`${MY_LEARNING}/${card.id}`}
              className="block rounded-xl border border-border bg-surface p-4 hover:border-accent transition-colors"
            >
              <p className="text-[11px] text-ink-muted">{card.schedule}</p>
              <h2 className="mt-1 text-base font-semibold text-ink">{card.title}</h2>
              {card.description ? (
                <p className="mt-1 text-sm text-ink-secondary line-clamp-3">{card.description}</p>
              ) : null}
              <div className="mt-3">
                <StatusChip label={card.label} severity={card.severity} />
              </div>
            </Link>
          ))}
        </div>
      )}
    </PageShell>
  );
}
