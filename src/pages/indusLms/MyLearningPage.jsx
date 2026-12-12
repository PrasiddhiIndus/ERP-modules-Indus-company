import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Lock } from 'lucide-react';
import {
  EmptyState,
  InlineAlert,
  KpiTile,
  PageShell,
  StatusChip,
} from '../../components/erpUi';
import { lmsLearner } from './lmsApi';
import { MY_LEARNING } from './lmsAccess';
import {
  courseModules,
  learningSteps,
  modulePhaseLabel,
  useStudioSnapshot,
} from './lmsStudioStore';

function formatDay(value) {
  if (!value) return '';
  const [year, month, day] = String(value).split('-');
  if (!year || !month || !day) return value;
  return `${day}-${month}-${year}`;
}

function studioCard(course, progress) {
  const steps = learningSteps(course);
  const index = progress?.stepIndex || 0;
  const max = progress?.maxStepIndex || 0;
  let label = 'Not started';
  let severity = 'neutral';
  if (progress?.certificate) {
    label = 'Certified';
    severity = 'info';
  } else if (progress?.examResult && !progress.examResult.passed) {
    label = 'Exam not passed';
    severity = 'warning';
  } else if (progress?.examPhase === 'running' || index > 0 || max > 0) {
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
    studio: true,
    course,
    progress: progress || {},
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
    studio: false,
  }));
  const cards = [...studioCards, ...assignedCards];
  const certified = cards.filter((card) => card.label === 'Certified' || card.label === 'Passed').length;

  return (
    <PageShell>
      <div className="mb-4">
        <h1 className="type-page-title text-ink">My Learning</h1>
        <p className="type-meta text-ink-secondary mt-1">
          Open a course and finish each module in order. View the lesson images, read the notes and PDF to the end, then take the module test. You can go back. The next step stays locked until this one is complete.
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
        <KpiTile label="In progress" value={String(cards.filter((c) => c.severity === 'warning').length)} />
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
              {card.studio ? <ModulePreview course={card.course} progress={card.progress} /> : null}
              <div className="mt-3 flex items-center justify-between gap-2">
                <StatusChip label={card.label} severity={card.severity} />
                <span className="text-xs font-medium text-accent">
                  {card.label === 'Not started' ? 'Start' : card.label === 'Certified' ? 'Open' : 'Continue'}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </PageShell>
  );
}

function ModulePreview({ course, progress }) {
  const modules = courseModules(course);
  const steps = learningSteps(course);
  const max = progress?.maxStepIndex || 0;
  if (!modules.length) return null;
  return (
    <ol className="mt-3 space-y-1.5">
      {modules.map((mod, index) => {
        const learnIndex = steps.findIndex((s) => s.kind === 'learn' && s.module?.id === mod.id);
        const quizIndex = steps.findIndex((s) => s.kind === 'quiz' && s.module?.id === mod.id);
        const unlocked = learnIndex >= 0 && learnIndex <= max;
        const done =
          Boolean(progress?.quizSubmitted?.[mod.id]) ||
          (quizIndex >= 0 && quizIndex < max) ||
          (quizIndex < 0 && learnIndex >= 0 && learnIndex < max);
        return (
          <li
            key={mod.id}
            className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs"
          >
            <span className="min-w-0 truncate text-ink">
              {index + 1}. {mod.title || `Module ${index + 1}`}
            </span>
            <span className="inline-flex items-center gap-1 shrink-0 text-ink-muted">
              {done ? <Check className="h-3.5 w-3.5 text-accent" /> : unlocked ? null : <Lock className="h-3.5 w-3.5" />}
              {done ? 'Completed' : unlocked ? modulePhaseLabel(mod, progress) : 'Locked'}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
