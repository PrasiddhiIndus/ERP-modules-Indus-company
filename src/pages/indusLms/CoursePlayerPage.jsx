import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  InlineAlert,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  StatusChip,
  PageShell,
} from '../../components/erpUi';
import { lmsLearner } from './lmsApi';
import { presignLmsR2Get } from './lmsR2';
import { MY_LEARNING } from './lmsAccess';
import LearningPlayerPage from './LearningPlayerPage';
import { isStudioCourseId } from './lmsStudioStore';

export default function CoursePlayerPage() {
  const { courseId } = useParams();
  if (isStudioCourseId(courseId)) return <LearningPlayerPage />;
  return <ApiCoursePlayerPage />;
}

function ApiCoursePlayerPage() {
  const { courseId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [activeLessonId, setActiveLessonId] = useState(null);
  const [fileUrl, setFileUrl] = useState('');
  const [tab, setTab] = useState('lessons');

  const load = async () => {
    try {
      const detail = await lmsLearner.getCourse(courseId);
      setData(detail);
      if (!activeLessonId && detail.lessons?.[0]) setActiveLessonId(detail.lessons[0].id);
    } catch (err) {
      setError(err.message || 'Could not load course.');
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId]);

  const progressMap = useMemo(() => {
    const m = {};
    for (const p of data?.progress || []) m[p.lesson_id] = p;
    return m;
  }, [data]);

  const lesson = (data?.lessons || []).find((l) => l.id === activeLessonId) || null;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setFileUrl('');
      if (!lesson?.object_key) return;
      try {
        const url = await presignLmsR2Get(lesson.object_key, {
          download: false,
          fileName: lesson.title,
        });
        if (!cancelled) setFileUrl(url);
      } catch (err) {
        if (!cancelled) setError(err.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lesson?.id, lesson?.object_key, lesson?.title]);

  const markComplete = async () => {
    if (!lesson) return;
    try {
      await lmsLearner.saveProgress(lesson.id, { completed: true });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const startExam = async () => {
    if (!data?.exam?.id) return;
    try {
      const { attempt } = await lmsLearner.startExam(data.exam.id);
      navigate(`${MY_LEARNING}/${courseId}/exam/${attempt.id}`);
    } catch (err) {
      setError(err.message);
    }
  };

  const downloadCert = async () => {
    try {
      const blob = await lmsLearner.downloadCertificatePdf(courseId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `certificate.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    }
  };

  if (!data && !error) {
    return (
      <PageShell>
        <p className="text-sm text-ink-secondary">Loading course…</p>
      </PageShell>
    );
  }

  if (!data) {
    return (
      <PageShell>
        <InlineAlert tone="error">{error}</InlineAlert>
      </PageShell>
    );
  }

  const attemptsUsed = (data.attempts || []).filter((a) => a.status !== 'in_progress').length;
  const best = (data.attempts || [])
    .filter((a) => a.status === 'submitted' && a.percent != null)
    .reduce((m, a) => Math.max(m, Number(a.percent)), 0);

  return (
    <PageShell>
      <div className="mb-3">
        <Link to={MY_LEARNING} className="text-xs text-accent hover:underline">
          ← My Learning
        </Link>
        <h1 className="type-page-title text-ink mt-1">{data.course.title}</h1>
        <p className="type-meta text-ink-secondary mt-1">{data.course.description}</p>
      </div>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <div className="flex gap-2 mb-3">
        <button
          type="button"
          className={`h-8 px-3 rounded-md text-sm border ${tab === 'lessons' ? 'bg-accent text-white border-accent' : 'border-border'}`}
          onClick={() => setTab('lessons')}
        >
          Lessons
        </button>
        <button
          type="button"
          className={`h-8 px-3 rounded-md text-sm border ${tab === 'refs' ? 'bg-accent text-white border-accent' : 'border-border'}`}
          onClick={() => setTab('refs')}
        >
          Reference materials
        </button>
        <button
          type="button"
          className={`h-8 px-3 rounded-md text-sm border ${tab === 'exam' ? 'bg-accent text-white border-accent' : 'border-border'}`}
          onClick={() => setTab('exam')}
        >
          Exam
        </button>
      </div>

      {tab === 'lessons' && (
        <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
          <SectionCard title="Contents">
            <ul className="space-y-1">
              {(data.lessons || []).map((l, i) => {
                const done = progressMap[l.id]?.completed;
                return (
                  <li key={l.id}>
                    <button
                      type="button"
                      onClick={() => setActiveLessonId(l.id)}
                      className={`w-full text-left text-sm px-2 py-1.5 rounded ${
                        activeLessonId === l.id ? 'bg-accent-soft text-accent' : 'hover:bg-surface-sunken'
                      }`}
                    >
                      {i + 1}. {l.title} {done ? '✓' : ''}
                    </button>
                  </li>
                );
              })}
            </ul>
          </SectionCard>

          <SectionCard
            title={lesson?.title || 'Select a lesson'}
            right={
              lesson ? (
                <PrimaryButton type="button" onClick={markComplete} disabled={Boolean(progressMap[lesson.id]?.completed)}>
                  {progressMap[lesson.id]?.completed ? 'Completed' : 'Mark complete'}
                </PrimaryButton>
              ) : null
            }
          >
            {!lesson ? (
              <p className="text-sm text-ink-secondary">Choose a lesson from the list.</p>
            ) : (
              <LessonViewer lesson={lesson} fileUrl={fileUrl} onComplete={markComplete} />
            )}
          </SectionCard>
        </div>
      )}

      {tab === 'refs' && (
        <SectionCard title="Reference materials">
          {(data.reference_docs || []).length === 0 ? (
            <p className="text-sm text-ink-secondary">No reference documents for this course.</p>
          ) : (
            <ul className="space-y-2">
              {data.reference_docs.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 text-sm border border-border rounded-md px-3 py-2">
                  <span>{d.title}</span>
                  <SecondaryButton
                    type="button"
                    onClick={async () => {
                      const url = await presignLmsR2Get(d.object_key, {
                        download: d.allow_download,
                        fileName: d.file_name || d.title,
                      });
                      window.open(url, '_blank', 'noopener,noreferrer');
                    }}
                  >
                    Open
                  </SecondaryButton>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      )}

      {tab === 'exam' && (
        <SectionCard title="Exam">
          {!data.exam ? (
            <p className="text-sm text-ink-secondary">No exam configured for this course.</p>
          ) : (
            <div className="space-y-3 text-sm">
              <p>
                <strong>{data.exam.title}</strong> — {data.exam.question_count} questions, {data.exam.time_limit_minutes}{' '}
                minutes, pass mark {data.exam.pass_percent}%.
              </p>
              <p>
                Attempts used: {attemptsUsed} / {data.exam.max_attempts}
                {best > 0 ? ` · Best score: ${best}%` : ''}
              </p>
              {data.certificate ? (
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip
                    label={`Certificate ${data.certificate.certificate_number}`}
                    severity="info"
                  />
                  <span>Best {data.certificate.best_percent}%</span>
                  <PrimaryButton type="button" onClick={downloadCert}>
                    Download certificate
                  </PrimaryButton>
                </div>
              ) : null}
              <div className="flex gap-2">
                <PrimaryButton type="button" onClick={startExam}>
                  {attemptsUsed > 0 ? 'Retake exam' : 'Start exam'}
                </PrimaryButton>
              </div>
              {(data.attempts || []).length > 0 ? (
                <div className="mt-3">
                  <h3 className="font-semibold mb-1">Attempt history</h3>
                  <ul className="space-y-1">
                    {data.attempts.map((a) => (
                      <li key={a.id}>
                        #{a.attempt_number} — {a.status}
                        {a.percent != null ? ` · ${a.percent}%` : ''}
                        {a.passed != null ? (a.passed ? ' · pass' : ' · fail') : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </SectionCard>
      )}
    </PageShell>
  );
}

function LessonViewer({ lesson, fileUrl, onComplete }) {
  if (lesson.lesson_type === 'rich_text') {
    return <div className="prose prose-sm max-w-none whitespace-pre-wrap">{lesson.rich_text}</div>;
  }

  if (lesson.lesson_type === 'video') {
    if (lesson.external_url && /youtube|youtu\.be|vimeo/i.test(lesson.external_url)) {
      const embed = toEmbedUrl(lesson.external_url);
      return (
        <div className="aspect-video w-full max-w-3xl">
          <iframe title={lesson.title} src={embed} className="w-full h-full rounded-md border border-border" allowFullScreen />
        </div>
      );
    }
    if (fileUrl || lesson.external_url) {
      return (
        <video
          controls
          className="w-full max-w-3xl rounded-md border border-border"
          src={fileUrl || lesson.external_url}
          onEnded={() => onComplete?.()}
        />
      );
    }
    return <p className="text-sm text-ink-secondary">Video not available.</p>;
  }

  if (lesson.lesson_type === 'image') {
    return fileUrl ? (
      <img src={fileUrl} alt={lesson.title} className="max-w-full rounded-md border border-border" />
    ) : (
      <p className="text-sm text-ink-secondary">Loading image…</p>
    );
  }

  if (lesson.lesson_type === 'pdf') {
    return fileUrl ? (
      <iframe title={lesson.title} src={fileUrl} className="w-full h-[70vh] rounded-md border border-border" />
    ) : (
      <p className="text-sm text-ink-secondary">Loading PDF…</p>
    );
  }

  return null;
}

function toEmbedUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) return `https://www.youtube.com/embed/${u.pathname.slice(1)}`;
    if (u.hostname.includes('youtube.com')) {
      const id = u.searchParams.get('v');
      if (id) return `https://www.youtube.com/embed/${id}`;
    }
    if (u.hostname.includes('vimeo.com')) {
      const id = u.pathname.split('/').filter(Boolean).pop();
      return `https://player.vimeo.com/video/${id}`;
    }
  } catch {
    /* ignore */
  }
  return url;
}
