import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Check, ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import LessonPdfReader, { LessonTextReader } from './LessonPdfReader';
import {
  InlineAlert,
  PageShell,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  StatusChip,
} from '../../components/erpUi';
import { useAuth } from '../../contexts/AuthContext';
import { INDUS_LOGO_SRC } from '../../constants/branding';
import { MY_LEARNING } from './lmsAccess';
import {
  courseModules,
  downloadCertificatePng,
  getStudioSnapshot,
  isModuleLearnComplete,
  learningSteps,
  moduleLearnState,
  moduleLessonPack,
  modulePhaseLabel,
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
          number: `IFS-LRN-${issued.getFullYear()}-${issued.getTime().toString(36).toUpperCase()}`,
          learnerName,
          courseTitle: liveCourse.title,
          companyName: 'Indus Fire Safety Pvt. Ltd.',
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
    if (step?.kind === 'learn' && !isModuleLearnComplete(step.module, progress)) return;
    if (step?.kind === 'quiz' && !progress.quizSubmitted?.[step.module.id]) return;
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
        <ModulePath
          course={course}
          steps={steps}
          progress={progress}
          stepIndex={stepIndex}
          examLocked={progress.examPhase === 'running'}
          onGo={goTo}
        />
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
    const next = steps[stepIndex + 1];
    return shell(
      <ModuleLessonFlow
        module={step.module}
        courseTitle={course.title}
        progress={progress}
        nextLabel={
          next?.kind === 'quiz' ? 'Start module test' : next ? 'Next module' : 'Finish lesson'
        }
        onProgress={(patch) =>
          patchStudioProgress(course.id, {
            learnProgress: {
              ...(progress.learnProgress || {}),
              [step.module.id]: {
                ...moduleLearnState(progress, step.module.id),
                ...patch,
              },
            },
          })
        }
        onReady={next ? goNext : undefined}
      />
    );
  }

  if (step.kind === 'quiz') {
    const questions = usableQuestions(step.module.questions);
    const submitted = Boolean(progress.quizSubmitted?.[step.module.id]);
    const answers = progress.quizAnswers?.[step.module.id] || {};
    const checked = progress.quizChecked?.[step.module.id] || {};
    const quizIndex = Math.min(
      Number(progress.quizIndex?.[step.module.id]) || 0,
      Math.max(questions.length - 1, 0)
    );
    return shell(
      <ModuleTest
        module={step.module}
        questions={questions}
        answers={answers}
        checked={checked}
        quizIndex={quizIndex}
        submitted={submitted}
        nextLabel={
          steps[stepIndex + 1]?.kind === 'exam'
            ? 'Continue to certification exam'
            : steps[stepIndex + 1]
              ? 'Unlock next module'
              : ''
        }
        onPick={(questionId, optionId) => {
          if (submitted || checked[questionId]) return;
          patchStudioProgress(course.id, {
            quizAnswers: {
              ...(progress.quizAnswers || {}),
              [step.module.id]: { ...answers, [questionId]: optionId },
            },
          });
        }}
        onCheck={() => {
          const current = questions[quizIndex];
          if (!current || !answers[current.id] || checked[current.id]) return;
          const nextChecked = { ...checked, [current.id]: true };
          const allDone = questions.every((q) => nextChecked[q.id]);
          patchStudioProgress(course.id, {
            quizChecked: { ...(progress.quizChecked || {}), [step.module.id]: nextChecked },
            quizSubmitted: allDone
              ? { ...(progress.quizSubmitted || {}), [step.module.id]: true }
              : progress.quizSubmitted,
          });
        }}
        onBack={() => {
          if (quizIndex <= 0) return;
          patchStudioProgress(course.id, {
            quizIndex: { ...(progress.quizIndex || {}), [step.module.id]: quizIndex - 1 },
          });
        }}
        onForward={() => {
          const current = questions[quizIndex];
          if (!current || !checked[current.id]) return;
          if (quizIndex + 1 >= questions.length) return;
          patchStudioProgress(course.id, {
            quizIndex: { ...(progress.quizIndex || {}), [step.module.id]: quizIndex + 1 },
          });
        }}
        onContinue={steps[stepIndex + 1] ? goNext : undefined}
      />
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

function ModulePath({ course, steps, progress, stepIndex, examLocked, onGo }) {
  const modules = courseModules(course);
  const max = progress.maxStepIndex || 0;
  return (
    <div className="mb-4 rounded-xl border border-border bg-surface p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted mb-2">Modules</p>
      <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {modules.map((mod, index) => {
          const learnIndex = steps.findIndex((s) => s.kind === 'learn' && s.module?.id === mod.id);
          const quizIndex = steps.findIndex((s) => s.kind === 'quiz' && s.module?.id === mod.id);
          const unlocked = learnIndex >= 0 && learnIndex <= max;
          const current =
            (stepIndex === learnIndex || stepIndex === quizIndex) && !examLocked;
          const done =
            (quizIndex >= 0 && quizIndex < max) ||
            (quizIndex < 0 && learnIndex >= 0 && learnIndex < max) ||
            Boolean(progress.quizSubmitted?.[mod.id]);
          const phase = unlocked ? modulePhaseLabel(mod, progress) : 'Locked';
          return (
            <li key={mod.id}>
              <button
                type="button"
                disabled={!unlocked || examLocked}
                onClick={() => {
                  const quizReady = learnIndex >= 0 && learnIndex < max;
                  onGo(done || (quizReady && quizIndex >= 0 && stepIndex === quizIndex) ? (quizIndex >= 0 ? quizIndex : learnIndex) : learnIndex);
                }}
                className={`w-full rounded-lg border px-3 py-2.5 text-left transition ${
                  current
                    ? 'border-accent bg-accent-soft'
                    : unlocked
                      ? 'border-border bg-surface hover:border-accent'
                      : 'border-border bg-surface-sunken text-ink-muted'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-ink truncate">
                    {index + 1}. {mod.title || `Module ${index + 1}`}
                  </p>
                  {done ? (
                    <Check className="h-4 w-4 text-accent shrink-0" aria-hidden />
                  ) : unlocked ? null : (
                    <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  )}
                </div>
                <p className="mt-1 text-xs text-ink-muted">{done ? 'Completed · locked' : phase}</p>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ModuleLessonFlow({ module, courseTitle, progress, nextLabel, onProgress, onReady }) {
  const pack = moduleLessonPack(module);
  const state = moduleLearnState(progress, module.id);
  const imagesDone = !pack.images.length || Boolean(state.imagesComplete);
  const textsDone = !pack.texts.length || Boolean(state.textsComplete);
  const pdfsDone = !pack.pdfs.length || Boolean(state.pdfComplete);
  const lessonDone = imagesDone && textsDone && pdfsDone;
  const imageIndex = Math.min(Number(state.imageIndex) || 0, Math.max(pack.images.length - 1, 0));
  const textIndex = Math.min(Number(state.textIndex) || 0, Math.max(pack.texts.length - 1, 0));
  const pdfIndex = Math.min(Number(state.pdfIndex) || 0, Math.max(pack.pdfs.length - 1, 0));
  const image = pack.images[imageIndex] || null;
  const note = pack.texts[textIndex] || null;
  const pdf = pack.pdfs[pdfIndex] || null;
  const noteReached = Boolean(state.textReachedIds?.[note?.id]);
  const noteRead = Boolean(state.textReadIds?.[note?.id]);
  const pdfReached = Boolean(state.pdfReachedIds?.[pdf?.id]);
  const pdfRead = Boolean(state.pdfReadIds?.[pdf?.id]);

  const markImageSeen = () => {
    const seen = new Set(state.seenImageIds || []);
    if (image?.id) seen.add(image.id);
    const nextIndex = Math.min(imageIndex + 1, pack.images.length - 1);
    const complete = seen.size >= pack.images.length && imageIndex >= pack.images.length - 1;
    onProgress({
      seenImageIds: [...seen],
      imageIndex: complete ? imageIndex : nextIndex,
      imagesComplete: complete,
    });
  };

  const finishNote = () => {
    if (!noteRead) return;
    if (textIndex + 1 < pack.texts.length) {
      onProgress({ textIndex: textIndex + 1 });
      return;
    }
    onProgress({ textsComplete: true });
  };

  const finishPdf = () => {
    if (!pdfRead) return;
    if (pdfIndex + 1 < pack.pdfs.length) {
      onProgress({ pdfIndex: pdfIndex + 1 });
      return;
    }
    onProgress({ pdfComplete: true });
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="border-b border-border px-4 py-4 sm:px-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-muted">Module lesson</p>
        <h2 className="mt-1 text-xl font-semibold text-ink">{module.title || courseTitle}</h2>
        {module.description ? <p className="mt-2 text-sm leading-6 text-ink-secondary">{module.description}</p> : null}
      </div>

      <div className="px-4 py-5 sm:px-6">
        {!pack.images.length && !pack.texts.length && !pack.pdfs.length ? (
          <p className="text-sm text-ink-secondary">No lesson file is on this module yet.</p>
        ) : null}

        {!imagesDone && image ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-accent">Lesson image</p>
                <p className="text-sm text-ink-secondary">
                  {imageIndex + 1} of {pack.images.length}
                </p>
              </div>
              <p className="max-w-[60%] truncate text-xs text-ink-muted">{image.name}</p>
            </div>
            <div className="flex min-h-[320px] items-center justify-center rounded-2xl bg-[#0f172a] p-4 sm:p-6">
              <img
                src={image.dataUrl}
                alt={image.name || `Lesson image ${imageIndex + 1}`}
                className="max-h-[68vh] w-auto max-w-full rounded-lg object-contain shadow-lg"
              />
            </div>
            <div className="flex justify-center gap-1.5">
              {pack.images.map((file, index) => (
                <span
                  key={file.id}
                  className={`h-1.5 rounded-full ${index === imageIndex ? 'w-6 bg-accent' : 'w-1.5 bg-border'}`}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <SecondaryButton
                type="button"
                disabled={imageIndex <= 0}
                onClick={() => onProgress({ imageIndex: imageIndex - 1 })}
              >
                <span className="inline-flex items-center gap-1">
                  <ChevronLeft className="h-4 w-4" /> Previous
                </span>
              </SecondaryButton>
              <PrimaryButton type="button" onClick={markImageSeen}>
                <span className="inline-flex items-center gap-1">
                  {imageIndex + 1 < pack.images.length ? 'Next image' : 'Continue'}
                  <ChevronRight className="h-4 w-4" />
                </span>
              </PrimaryButton>
            </div>
          </div>
        ) : null}

        {imagesDone && !textsDone && note ? (
          <div className="space-y-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-accent">Lesson notes</p>
              <p className="text-sm text-ink-secondary">
                {textIndex + 1} of {pack.texts.length} · {note.name}
              </p>
            </div>
            <LessonTextReader
              file={note}
              alreadyRead={noteReached}
              onReachedEnd={() =>
                onProgress({
                  textReachedIds: { ...(state.textReachedIds || {}), [note.id]: true },
                })
              }
            />
            {noteReached ? (
              <label className="flex items-start gap-2 rounded-xl border border-border bg-surface-sunken px-4 py-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={noteRead}
                  onChange={(e) =>
                    onProgress({
                      textReadIds: { ...(state.textReadIds || {}), [note.id]: e.target.checked },
                    })
                  }
                />
                <span>I have read these notes.</span>
              </label>
            ) : (
              <p className="text-xs text-ink-muted">Scroll to the end of the notes. Then confirm you have read them.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <SecondaryButton
                type="button"
                disabled={textIndex <= 0}
                onClick={() => onProgress({ textIndex: textIndex - 1 })}
              >
                Previous notes
              </SecondaryButton>
              <PrimaryButton type="button" disabled={!noteRead} onClick={finishNote}>
                Continue
              </PrimaryButton>
            </div>
          </div>
        ) : null}

        {imagesDone && textsDone && !pdfsDone && pdf ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-accent">Lesson PDF</p>
                <p className="text-sm text-ink-secondary">
                  {pdfIndex + 1} of {pack.pdfs.length}
                </p>
              </div>
              <p className="max-w-[60%] truncate text-xs text-ink-muted">{pdf.name}</p>
            </div>
            <LessonPdfReader
              file={pdf}
              alreadyRead={pdfReached}
              onReachedEnd={() =>
                onProgress({
                  pdfReachedIds: { ...(state.pdfReachedIds || {}), [pdf.id]: true },
                })
              }
            />
            {pdfReached ? (
              <label className="flex items-start gap-2 rounded-xl border border-border bg-surface-sunken px-4 py-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={pdfRead}
                  onChange={(e) =>
                    onProgress({
                      pdfReadIds: { ...(state.pdfReadIds || {}), [pdf.id]: e.target.checked },
                    })
                  }
                />
                <span>I have read this PDF.</span>
              </label>
            ) : (
              <p className="text-xs text-ink-muted">Scroll to the end of the PDF. Then confirm you have read it.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <SecondaryButton
                type="button"
                disabled={pdfIndex <= 0}
                onClick={() => onProgress({ pdfIndex: pdfIndex - 1 })}
              >
                Previous PDF
              </SecondaryButton>
              <PrimaryButton type="button" disabled={!pdfRead} onClick={finishPdf}>
                {pdfIndex + 1 < pack.pdfs.length ? 'Next PDF' : 'Continue to test'}
              </PrimaryButton>
            </div>
          </div>
        ) : null}

        {lessonDone ? (
          <div className="rounded-xl border border-border bg-surface-sunken px-4 py-4">
            <p className="text-sm font-medium text-ink">Lesson complete</p>
            <p className="mt-1 text-sm text-ink-secondary">
              Images, notes, and PDF for this module are finished. The module test is next.
            </p>
            {onReady ? (
              <div className="mt-3">
                <PrimaryButton type="button" onClick={onReady}>
                  {nextLabel}
                </PrimaryButton>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ModuleTest({
  module,
  questions,
  answers,
  checked,
  quizIndex,
  submitted,
  nextLabel,
  onPick,
  onCheck,
  onBack,
  onForward,
  onContinue,
}) {
  const current = questions[quizIndex];
  const revealed = Boolean(current && (checked[current.id] || submitted));
  const picked = current ? answers[current.id] || '' : '';
  const correct = current?.correct_option_ids?.[0] || '';
  const wrong = revealed && picked && picked !== correct;
  const score = questions.filter((q) => answers[q.id] === q.correct_option_ids[0]).length;

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface">
      <style>{`@keyframes lms-shake{0%,100%{transform:translateX(0)}20%{transform:translateX(-7px)}40%{transform:translateX(7px)}60%{transform:translateX(-5px)}80%{transform:translateX(5px)}}`}</style>
      <div className="border-b border-border px-4 py-4 sm:px-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-muted">Module test</p>
        <h2 className="mt-1 text-xl font-semibold text-ink">{module.title || 'Topic'}</h2>
        <p className="mt-1 text-sm text-ink-secondary">
          Question {Math.min(quizIndex + 1, questions.length)} of {questions.length}
          {submitted ? ` · Score ${score}/${questions.length}` : ''}
        </p>
      </div>
      <div className="px-4 py-5 sm:px-6">
        {submitted ? (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-border bg-surface-sunken px-3 py-2 text-sm text-ink">
            <Lock className="h-4 w-4 text-accent" />
            This test is completed and locked.
          </div>
        ) : null}
        {current ? (
          <div className={wrong ? 'animate-[lms-shake_0.45s_ease-in-out]' : ''}>
            <QuestionList
              questions={[current]}
              answers={answers}
              revealed={revealed}
              onPick={onPick}
            />
          </div>
        ) : (
          <p className="text-sm text-ink-secondary">No test questions on this module.</p>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          <SecondaryButton type="button" disabled={quizIndex <= 0} onClick={onBack}>
            Previous
          </SecondaryButton>
          {!submitted && current && !checked[current.id] ? (
            <PrimaryButton type="button" disabled={!picked} onClick={onCheck}>
              Check answer
            </PrimaryButton>
          ) : null}
          {!submitted && current && checked[current.id] && quizIndex + 1 < questions.length ? (
            <PrimaryButton type="button" onClick={onForward}>
              Next question
            </PrimaryButton>
          ) : null}
          {submitted && onContinue ? (
            <PrimaryButton type="button" onClick={onContinue}>
              {nextLabel}
            </PrimaryButton>
          ) : null}
        </div>
      </div>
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
        <PrimaryButton type="button" onClick={() => void downloadCertificatePng(certificateView(certificate))}>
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
  const pieces = Array.from({ length: 72 }, (_, i) => ({
    id: i,
    left: (i * 17) % 100,
    delay: (i % 12) * 0.08,
    duration: 2.6 + (i % 5) * 0.25,
    size: 8 + (i % 4) * 3,
    round: i % 3 === 0,
    color: ['#c4121a', '#1f7a3a', '#d4a017', '#ffffff', '#8f1016'][i % 5],
  }));
  return (
    <div className="fixed inset-0 z-[220] flex items-center justify-center p-3 sm:p-6">
      <style>{`
        @keyframes lms-confetti{0%{transform:translateY(-16vh) rotate(0deg);opacity:1}100%{transform:translateY(112vh) rotate(640deg);opacity:.15}}
        @keyframes lms-pop{0%{transform:scale(.72);opacity:0}70%{transform:scale(1.04);opacity:1}100%{transform:scale(1);opacity:1}}
        @keyframes lms-burst{0%{transform:scale(.4);opacity:.9}100%{transform:scale(1.8);opacity:0}}
      `}</style>
      <button type="button" className="absolute inset-0 bg-black/70" aria-label="Close celebration" onClick={onClose} />
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {pieces.map((piece) => (
          <span
            key={piece.id}
            style={{
              position: 'absolute',
              left: `${piece.left}%`,
              top: 0,
              width: piece.size,
              height: piece.round ? piece.size : piece.size + 8,
              borderRadius: piece.round ? 999 : 2,
              background: piece.color,
              animation: `lms-confetti ${piece.duration}s ${piece.delay}s linear forwards`,
            }}
          />
        ))}
      </div>
      <div
        className="relative z-10 w-full max-w-3xl rounded-2xl border border-[#c4121a]/30 bg-[#16181d] p-4 shadow-modal sm:p-6"
        style={{ animation: 'lms-pop 0.55s cubic-bezier(.2,.9,.2,1) both' }}
      >
        <div className="pointer-events-none absolute left-1/2 top-8 h-24 w-24 -translate-x-1/2 rounded-full bg-[#c4121a]/30" style={{ animation: 'lms-burst 1.1s ease-out both' }} />
        <p className="text-center text-xs font-semibold tracking-[0.22em] text-[#f0c14a]">CONGRATULATIONS</p>
        <h2 className="mt-1 text-center text-2xl font-semibold text-white">Certificate issued</h2>
        <p className="mt-1 text-center text-sm text-white/75">
          {certificate.learnerName} has completed {course.title}.
        </p>
        <div className="mt-4">
          <CertificateCard certificate={certificate} />
        </div>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <PrimaryButton type="button" onClick={() => void downloadCertificatePng(certificateView(certificate))}>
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
    <div className="relative overflow-hidden rounded-lg border-[3px] border-[#8f1016] bg-[#fffaf6] px-5 py-6 text-center shadow-sm sm:px-8 sm:py-7">
      <div className="pointer-events-none absolute inset-3 rounded-md border border-[#d4a017]" />
      <img
        src={INDUS_LOGO_SRC}
        alt=""
        className="pointer-events-none absolute left-1/2 top-1/2 h-52 w-52 -translate-x-1/2 -translate-y-1/2 object-contain opacity-[0.08]"
      />
      <div className="relative z-10">
        <img src={INDUS_LOGO_SRC} alt="Indus Fire Safety" className="mx-auto h-16 w-16 object-contain sm:h-[72px] sm:w-[72px]" />
        <p className="mt-2 text-[11px] font-semibold tracking-[0.18em] text-[#8f1016]">INDUS FIRE SAFETY PVT. LTD.</p>
        <p className="mt-1 text-[10px] tracking-[0.16em] text-[#6b5a3e]">SINCE 1993 · LEARNING & CERTIFICATION</p>
        <div className="mx-auto mt-3 h-px w-40 bg-[#d4a017]" />
        <p className="mt-3 font-serif text-xl text-[#1f2933] sm:text-2xl">Certificate of Completion</p>
        <p className="mt-4 text-xs uppercase tracking-[0.14em] text-[#6b7280]">This is to certify that</p>
        <p className="mt-1 font-serif text-3xl italic text-[#8f1016] sm:text-4xl">{view.learnerName}</p>
        <p className="mt-3 text-sm text-[#374151]">has successfully qualified and completed</p>
        <p className="mt-1 text-[11px] uppercase tracking-[0.16em] text-[#6b7280]">Course</p>
        <p className="mt-1 font-serif text-2xl font-semibold text-[#1f7a3a] sm:text-3xl">{view.courseTitle || 'Course'}</p>
        <p className="mt-4 text-xs text-[#4b5563]">Issued on {view.issuedLabel}</p>
      </div>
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
