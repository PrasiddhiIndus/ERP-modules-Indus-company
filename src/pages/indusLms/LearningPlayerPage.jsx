import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  InlineAlert,
  PageShell,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  StatusChip,
} from '../../components/erpUi';
import { useAuth } from '../../contexts/AuthContext';
import { MY_LEARNING } from './lmsAccess';
import {
  downloadCertificatePng,
  getStudioSnapshot,
  learningSteps,
  patchStudioProgress,
  resetStudioProgress,
  usableQuestions,
  useStudioSnapshot,
} from './lmsStudioStore';

export default function LearningPlayerPage() {
  const { courseId } = useParams();
  const { userProfile } = useAuth();
  const snap = useStudioSnapshot();
  const course = snap.courses.find((c) => c.id === courseId);
  const progress = snap.progress[courseId] || {};
  const steps = useMemo(() => learningSteps(course), [course]);
  const stepIndex = Math.min(progress.stepIndex || 0, Math.max(steps.length - 1, 0));
  const step = steps[stepIndex] || null;
  const [now, setNow] = useState(() => Date.now());
  const [lockNote, setLockNote] = useState('');
  const [error, setError] = useState('');
  const strikes = useRef(0);
  const submitLock = useRef(false);
  const advanceLock = useRef(false);

  const learnerName =
    userProfile?.full_name || userProfile?.username || userProfile?.email || 'Learner';

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  const examQuestions = usableQuestions(course?.exam?.questions);
  const examRunning = step?.kind === 'exam' && progress.examPhase === 'running';
  const intervalSec = Number(course?.exam?.interval_seconds) || 0;
  const durationMs = Math.max(1, Number(course?.exam?.duration_minutes) || 1) * 60 * 1000;
  const examLeftMs = progress.examStartedAt ? Math.max(0, progress.examStartedAt + durationMs - now) : durationMs;
  const questionLeftMs = progress.questionStartedAt
    ? Math.max(0, progress.questionStartedAt + intervalSec * 1000 - now)
    : intervalSec * 1000;

  const finishExam = () => {
    if (submitLock.current) return;
    const live = getStudioSnapshot();
    const liveCourse = live.courses.find((c) => c.id === courseId);
    const liveProgress = live.progress[courseId] || {};
    if (!liveCourse || liveProgress.examPhase === 'done') return;
    submitLock.current = true;
    const questions = usableQuestions(liveCourse.exam?.questions);
    const answers = liveProgress.examAnswers || {};
    let score = 0;
    const review = questions.map((q) => {
      const selected = answers[q.id] || '';
      const correct = q.correct_option_ids[0];
      const ok = selected === correct;
      if (ok) score += 1;
      return { id: q.id, stem: q.stem, selected, correct, ok, options: q.options };
    });
    const percent = questions.length ? Math.round((score / questions.length) * 100) : 0;
    const passed = percent >= Number(liveCourse.exam?.pass_percent || 70);
    const issued = new Date();
    const certificate = passed
      ? {
          number: `ILMS-${issued.getFullYear()}-${String(courseId).slice(-6).toUpperCase()}-${issued.getTime().toString(36).toUpperCase()}`,
          learnerName,
          courseTitle: liveCourse.title,
          percent,
          issued_at: issued.toISOString(),
        }
      : null;
    patchStudioProgress(courseId, {
      examPhase: 'done',
      examResult: { score, total: questions.length, percent, passed, review },
      certificate,
      celebrate: Boolean(passed),
    });
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    submitLock.current = false;
  };

  const advanceExamQuestion = () => {
    if (advanceLock.current) return;
    const live = getStudioSnapshot().progress[courseId] || {};
    if (live.examPhase !== 'running') return;
    advanceLock.current = true;
    const index = live.examIndex || 0;
    if (index + 1 >= examQuestions.length) {
      finishExam();
      advanceLock.current = false;
      return;
    }
    patchStudioProgress(courseId, { examIndex: index + 1, questionStartedAt: Date.now() });
    setTimeout(() => {
      advanceLock.current = false;
    }, 400);
  };

  useEffect(() => {
    if (!examRunning) return undefined;
    if (examLeftMs <= 0) finishExam();
    return undefined;
    // finishExam reads the latest snapshot; timer ticks are the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examRunning, examLeftMs <= 0]);

  useEffect(() => {
    if (!examRunning || intervalSec <= 0) return undefined;
    if (questionLeftMs <= 0) advanceExamQuestion();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examRunning, intervalSec, questionLeftMs <= 0, progress.examIndex]);

  useEffect(() => {
    if (!examRunning || course?.exam?.lock_screen === false) return undefined;
    let armed = false;
    const arm = setTimeout(() => {
      armed = true;
    }, 700);
    const root = document.documentElement;
    root.requestFullscreen?.().catch(() => {
      setLockNote('Fullscreen was blocked. Stay on this exam until you submit.');
    });
    const strike = (message) => {
      if (!armed) return;
      strikes.current += 1;
      if (strikes.current >= 2) {
        setLockNote('You left the exam twice. It has been submitted.');
        finishExam();
        return;
      }
      setLockNote(message);
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') strike('Screen lock: you left this exam. Leave again and it will be submitted.');
    };
    const onFs = () => {
      if (!document.fullscreenElement) strike('Screen lock: fullscreen was turned off. Leave the exam again and it will be submitted.');
    };
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && ['c', 'p', 'u', 's'].includes(e.key.toLowerCase())) e.preventDefault();
    };
    const onContext = (e) => e.preventDefault();
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('keydown', onKey);
    document.addEventListener('contextmenu', onContext);
    return () => {
      clearTimeout(arm);
      document.removeEventListener('visibilitychange', onVis);
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('contextmenu', onContext);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examRunning, course?.exam?.lock_screen]);

  if (!course) {
    return (
      <PageShell>
        <InlineAlert tone="error">This course is not on this browser.</InlineAlert>
        <Link to={MY_LEARNING} className="text-xs text-accent hover:underline">
          ← My Learning
        </Link>
      </PageShell>
    );
  }

  const goTo = (index) => {
    if (progress.examPhase === 'running') return;
    const max = progress.maxStepIndex || 0;
    if (index > max) return;
    patchStudioProgress(course.id, { stepIndex: index });
  };

  const goNext = () => {
    const next = Math.min(stepIndex + 1, steps.length - 1);
    patchStudioProgress(course.id, {
      stepIndex: next,
      maxStepIndex: Math.max(progress.maxStepIndex || 0, next),
    });
  };

  const shell = (children) => (
    <PageShell>
      <div className="mb-3">
        <Link to={MY_LEARNING} className="text-xs text-accent hover:underline">
          ← My Learning
        </Link>
        <h1 className="type-page-title text-ink mt-1">{course.title}</h1>
        <p className="type-meta text-ink-secondary mt-1">{course.description}</p>
        <p className="text-xs text-ink-muted mt-1">{scheduleLabel(course)}</p>
      </div>
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      {steps.length > 0 ? (
        <ol className="flex flex-wrap gap-2 mb-4">
          {steps.map((item, index) => {
            const reached = index <= (progress.maxStepIndex || 0);
            const current = index === stepIndex;
            return (
              <li key={item.key}>
                <button
                  type="button"
                  disabled={!reached || progress.examPhase === 'running'}
                  onClick={() => goTo(index)}
                  className={`h-8 px-3 rounded-full text-xs border ${
                    current
                      ? 'bg-accent text-white border-accent'
                      : reached
                        ? 'bg-surface border-border text-ink'
                        : 'bg-surface-sunken border-border text-ink-muted'
                  }`}
                >
                  {index + 1}. {item.label}
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <InlineAlert tone="info">This course has no lessons yet. Add files and questions, then come back.</InlineAlert>
      )}
      {children}
      {progress.celebrate && progress.certificate ? (
        <Celebration
          course={course}
          certificate={progress.certificate}
          onClose={() => patchStudioProgress(course.id, { celebrate: false })}
        />
      ) : null}
    </PageShell>
  );

  if (!step) return shell(null);

  if (step.kind === 'learn') {
    return shell(
      <SectionCard
        title={step.module.title || course.title}
        right={
          steps[stepIndex + 1] ? (
            <PrimaryButton type="button" onClick={goNext}>
              {steps[stepIndex + 1].kind === 'quiz' ? 'Continue to questions' : 'Next module'}
            </PrimaryButton>
          ) : null
        }
      >
        {step.module.description ? <p className="text-sm text-ink-secondary mb-3">{step.module.description}</p> : null}
        <LessonMaterials materials={step.module.materials || []} />
        {stepIndex >= steps.length - 1 ? (
          <p className="text-sm text-ink-secondary mt-3">This is the last step. Add a certification exam if learners should receive a certificate.</p>
        ) : null}
      </SectionCard>
    );
  }

  if (step.kind === 'quiz') {
    const questions = usableQuestions(step.module.questions);
    const submitted = Boolean(progress.quizSubmitted?.[step.module.id]);
    const answers = progress.quizAnswers?.[step.module.id] || {};
    return shell(
      <SectionCard title={`Check · ${step.module.title || 'Topic'}`}>
        <p className="text-xs text-ink-muted mb-3">Answer from the lesson you just read. A wrong choice shows the right answer.</p>
        <QuestionList
          questions={questions}
          answers={answers}
          revealed={submitted}
          onPick={(questionId, optionId) => {
            if (submitted) return;
            patchStudioProgress(course.id, {
              quizAnswers: {
                ...(progress.quizAnswers || {}),
                [step.module.id]: { ...answers, [questionId]: optionId },
              },
            });
          }}
        />
        <div className="mt-4 flex gap-2">
          {submitted && steps[stepIndex + 1] ? (
            <PrimaryButton type="button" onClick={goNext}>
              {steps[stepIndex + 1].kind === 'exam' ? 'Continue to certification exam' : 'Next module'}
            </PrimaryButton>
          ) : submitted ? (
            <p className="text-sm text-ink-secondary">You have finished the questions on this course.</p>
          ) : (
            <PrimaryButton
              type="button"
              disabled={questions.some((q) => !answers[q.id])}
              onClick={() =>
                patchStudioProgress(course.id, {
                  quizSubmitted: { ...(progress.quizSubmitted || {}), [step.module.id]: true },
                })
              }
            >
              Check answers
            </PrimaryButton>
          )}
        </div>
      </SectionCard>
    );
  }

  const result = progress.examResult;
  if (progress.examPhase !== 'running') {
    return shell(
      <SectionCard title={course.exam?.title || 'Certification exam'}>
        {progress.certificate ? (
          <CertificatePanel
            certificate={progress.certificate}
            onReset={() => resetStudioProgress(course.id)}
          />
        ) : result && !result.passed ? (
          <div className="space-y-3">
            <StatusChip label={`Not passed · ${result.percent}%`} severity="critical" />
            <p className="text-sm text-ink-secondary">
              Pass mark is {course.exam?.pass_percent || 70}%. Review the correct answers, then try the exam again.
            </p>
            <ReviewList review={result.review || []} />
            <PrimaryButton
              type="button"
              onClick={() =>
                patchStudioProgress(course.id, {
                  examPhase: 'ready',
                  examAnswers: {},
                  examIndex: 0,
                  examResult: null,
                  examStartedAt: null,
                  questionStartedAt: null,
                })
              }
            >
              Try the exam again
            </PrimaryButton>
          </div>
        ) : (
          <div className="space-y-3 text-sm text-ink-secondary">
            <p>
              {examQuestions.length} questions · {course.exam?.duration_minutes || 1} minutes ·{' '}
              {intervalSec > 0 ? `${intervalSec} seconds on each question` : 'no per-question timer'} · pass{' '}
              {course.exam?.pass_percent || 70}%
            </p>
            {course.exam?.lock_screen !== false ? (
              <p>The exam locks this window. Switching away is recorded. A second time submits the paper.</p>
            ) : null}
            <PrimaryButton
              type="button"
              onClick={() => {
                strikes.current = 0;
                submitLock.current = false;
                setLockNote('');
                setError('');
                patchStudioProgress(course.id, {
                  examPhase: 'running',
                  examIndex: 0,
                  examAnswers: {},
                  examStartedAt: Date.now(),
                  questionStartedAt: Date.now(),
                  examResult: null,
                });
              }}
            >
              Start exam
            </PrimaryButton>
          </div>
        )}
      </SectionCard>
    );
  }

  const examIndex = Math.min(progress.examIndex || 0, Math.max(examQuestions.length - 1, 0));
  const current = examQuestions[examIndex];
  const answers = progress.examAnswers || {};

  return (
    <div className="fixed inset-0 z-[200] overflow-auto bg-surface p-4 md:p-8">
      <div className="mx-auto max-w-3xl">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs text-ink-muted">{course.title}</p>
            <h1 className="text-lg font-semibold text-ink">{course.exam?.title || 'Certification exam'}</h1>
          </div>
          <span className={`text-lg font-semibold tabular-nums ${examLeftMs < 60000 ? 'text-critical' : 'text-ink'}`}>
            {formatClock(examLeftMs)}
            {intervalSec > 0 ? ` · ${formatClock(questionLeftMs)}` : ''}
          </span>
        </div>
        <SectionCard title={`Question ${examIndex + 1} of ${examQuestions.length}`}>
          {lockNote ? <InlineAlert tone="warning">{lockNote}</InlineAlert> : null}
          {course.exam?.lock_screen !== false ? (
            <p className="text-xs text-ink-muted mb-3">Screen lock is on. Stay in this window until you submit.</p>
          ) : null}
          {current ? (
            <QuestionList
              questions={[current]}
              answers={answers}
              revealed={false}
              onPick={(questionId, optionId) =>
                patchStudioProgress(course.id, { examAnswers: { ...answers, [questionId]: optionId } })
              }
            />
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {examIndex + 1 < examQuestions.length ? (
              <PrimaryButton type="button" onClick={advanceExamQuestion}>
                Next question
              </PrimaryButton>
            ) : (
              <PrimaryButton type="button" onClick={finishExam}>
                Submit exam
              </PrimaryButton>
            )}
            <SecondaryButton type="button" onClick={finishExam}>
              Leave and submit
            </SecondaryButton>
          </div>
        </SectionCard>
      </div>
    </div>
  );
}

function LessonMaterials({ materials }) {
  if (!materials.length) {
    return <p className="text-sm text-ink-secondary">No file on this topic yet. Read the description, then continue.</p>;
  }
  return (
    <div className="space-y-4">
      {materials.map((file) =>
        file.type === 'image' ? (
          <img key={file.id} src={file.dataUrl} alt={file.name} className="max-w-full rounded-md border border-border" />
        ) : (
          <iframe key={file.id} title={file.name} src={file.dataUrl} className="w-full h-[70vh] rounded-md border border-border" />
        )
      )}
    </div>
  );
}

function QuestionList({ questions, answers, revealed, onPick }) {
  return (
    <div className="space-y-4">
      {questions.map((q) => {
        const correct = q.correct_option_ids[0];
        const picked = answers[q.id] || '';
        const ok = picked === correct;
        const correctText = q.options.find((o) => o.id === correct)?.text || '';
        return (
          <fieldset key={q.id} className="space-y-2">
            <legend className="text-sm font-medium text-ink">{q.stem}</legend>
            {q.options.map((opt) => {
              const selected = picked === opt.id;
              let tone = 'border-border';
              if (revealed && opt.id === correct) tone = 'border-accent bg-accent-soft';
              else if (revealed && selected && !ok) tone = 'border-critical bg-red-50';
              else if (selected) tone = 'border-accent';
              return (
                <label key={opt.id} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm cursor-pointer ${tone}`}>
                  <input
                    type="radio"
                    name={q.id}
                    checked={selected}
                    onChange={() => onPick(q.id, opt.id)}
                    disabled={revealed}
                  />
                  <span>{opt.text}</span>
                </label>
              );
            })}
            {revealed ? (
              <p className={`text-xs ${ok ? 'text-accent' : 'text-critical'}`}>
                {ok ? 'Correct.' : `Not correct. The right answer is: ${correctText}`}
              </p>
            ) : null}
          </fieldset>
        );
      })}
    </div>
  );
}

function ReviewList({ review }) {
  return (
    <div className="space-y-3">
      {review.map((item, index) => {
        const correctText = item.options.find((o) => o.id === item.correct)?.text || '';
        const pickedText = item.options.find((o) => o.id === item.selected)?.text || 'No answer';
        return (
          <div key={item.id} className="rounded-md border border-border p-3 text-sm">
            <p className="font-medium text-ink">
              {index + 1}. {item.stem}
            </p>
            <p className={item.ok ? 'text-accent mt-1' : 'text-critical mt-1'}>
              {item.ok ? `Correct · ${pickedText}` : `Your answer: ${pickedText}. The right answer is: ${correctText}`}
            </p>
          </div>
        );
      })}
    </div>
  );
}

function CertificatePanel({ certificate, onReset }) {
  return (
    <div className="space-y-3">
      <StatusChip label="Certified" severity="info" />
      <CertificateCard certificate={certificate} />
      <div className="flex flex-wrap gap-2">
        <PrimaryButton type="button" onClick={() => downloadCertificatePng(certificateView(certificate))}>
          Download certificate
        </PrimaryButton>
        <SecondaryButton type="button" onClick={onReset}>
          Learn again
        </SecondaryButton>
      </div>
    </div>
  );
}

function Celebration({ course, certificate, onClose }) {
  const pieces = Array.from({ length: 42 }, (_, i) => ({
    id: i,
    left: (i * 37) % 100,
    delay: (i % 10) * 0.15,
    color: ['#0f766e', '#f59e0b', '#10b981', '#e11d48', '#0284c7'][i % 5],
  }));
  return (
    <div className="fixed inset-0 z-[220] flex items-center justify-center p-4">
      <style>{`@keyframes lms-confetti{0%{transform:translateY(-12vh) rotate(0deg);opacity:1}100%{transform:translateY(110vh) rotate(520deg);opacity:.2}}`}</style>
      <button type="button" className="absolute inset-0 bg-scrim" aria-label="Close celebration" onClick={onClose} />
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {pieces.map((piece) => (
          <span
            key={piece.id}
            style={{
              position: 'absolute',
              left: `${piece.left}%`,
              top: 0,
              width: 10,
              height: 16,
              background: piece.color,
              animation: `lms-confetti 3s ${piece.delay}s linear forwards`,
            }}
          />
        ))}
      </div>
      <div className="relative z-10 w-full max-w-xl rounded-xl border border-border bg-surface p-5 shadow-modal">
        <p className="text-xs font-semibold tracking-wide text-accent">YOU PASSED</p>
        <h2 className="text-xl font-semibold text-ink mt-1">Certificate ready</h2>
        <p className="text-sm text-ink-secondary mt-1">
          {certificate.learnerName} completed {course.title} with {certificate.percent}%.
        </p>
        <div className="mt-4">
          <CertificateCard certificate={certificate} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <PrimaryButton type="button" onClick={() => downloadCertificatePng(certificateView(certificate))}>
            Download certificate
          </PrimaryButton>
          <SecondaryButton type="button" onClick={onClose}>
            Close
          </SecondaryButton>
        </div>
      </div>
    </div>
  );
}

function CertificateCard({ certificate }) {
  const view = certificateView(certificate);
  return (
    <div className="rounded-md border-2 border-accent bg-[#f7fbfa] px-6 py-5 text-center">
      <p className="text-[11px] tracking-[0.2em] text-accent">INDUS LMS</p>
      <p className="mt-2 font-serif text-lg text-ink">Certificate of Completion</p>
      <p className="mt-3 text-xs text-ink-muted">This is to certify that</p>
      <p className="mt-1 font-serif text-2xl italic text-ink">{view.learnerName}</p>
      <p className="mt-2 text-xs text-ink-secondary">has successfully completed</p>
      <p className="mt-1 text-sm font-semibold text-accent">{view.courseTitle}</p>
      <p className="mt-3 text-xs text-ink-muted">
        Score {view.percent}% · {view.issuedLabel}
      </p>
      <p className="mt-1 text-[11px] text-ink-muted">{view.number}</p>
    </div>
  );
}

function certificateView(certificate) {
  const issued = certificate.issued_at ? new Date(certificate.issued_at) : new Date();
  const issuedLabel = issued.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  return { ...certificate, issuedLabel };
}

function scheduleLabel(course) {
  const start = formatDay(course.start_date);
  const end = formatDay(course.end_date);
  if (start === '—' && end === '—') return '';
  return `${start} – ${end}`;
}

function formatDay(value) {
  if (!value) return '—';
  const [year, month, day] = String(value).split('-');
  if (!year || !month || !day) return value;
  return `${day}-${month}-${year}`;
}

function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}
