import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  InlineAlert,
  PageShell,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  StatusChip,
} from '../../components/erpUi';
import { lmsLearner } from './lmsApi';
import { MY_LEARNING } from './lmsAccess';

export default function ExamTakePage() {
  const { courseId, attemptId } = useParams();
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(null);
  const [answers, setAnswers] = useState({});
  const [activeIdx, setActiveIdx] = useState(0);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    (async () => {
      try {
        const data = await lmsLearner.getAttempt(attemptId);
        setAttempt(data.attempt);
        const map = {};
        for (const q of data.attempt.questions || []) {
          map[q.question_id] = q.selected_option_ids || [];
        }
        setAnswers(map);
        if (data.attempt.status !== 'in_progress') setResult(data.attempt);
      } catch (err) {
        setError(err.message);
      }
    })();
  }, [attemptId]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!attempt || attempt.status !== 'in_progress') return;
    const expires = new Date(attempt.expires_at).getTime();
    if (now >= expires) {
      submit(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, attempt?.expires_at, attempt?.status]);

  useEffect(() => {
    if (!attempt || attempt.status !== 'in_progress') return;
    const t = setInterval(() => {
      const payload = Object.entries(answers).map(([question_id, selected_option_ids]) => ({
        question_id,
        selected_option_ids,
      }));
      lmsLearner.saveAnswers(attemptId, payload).catch(() => {});
    }, 15000);
    return () => clearInterval(t);
  }, [answers, attempt, attemptId]);

  const remainingSec = useMemo(() => {
    if (!attempt?.expires_at) return 0;
    return Math.max(0, Math.floor((new Date(attempt.expires_at).getTime() - now) / 1000));
  }, [attempt, now]);

  const questions = attempt?.questions || [];
  const current = questions[activeIdx];

  const toggleOption = (question, optionId) => {
    setAnswers((prev) => {
      const cur = prev[question.question_id] || [];
      if (question.question_type === 'mcq_multiple') {
        const next = cur.includes(optionId) ? cur.filter((id) => id !== optionId) : [...cur, optionId];
        return { ...prev, [question.question_id]: next };
      }
      return { ...prev, [question.question_id]: [optionId] };
    });
  };

  const submit = async (auto = false) => {
    if (submitting) return;
    if (!auto && !window.confirm('Submit this exam? You cannot change answers after submit.')) return;
    setSubmitting(true);
    setError('');
    try {
      const payload = Object.entries(answers).map(([question_id, selected_option_ids]) => ({
        question_id,
        selected_option_ids,
      }));
      const data = await lmsLearner.submitExam(attemptId, payload);
      setResult(data.attempt);
      setAttempt(data.attempt);
    } catch (err) {
      setError(err.message || 'Submit failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!attempt && !error) {
    return (
      <PageShell>
        <p className="text-sm text-ink-secondary">Loading exam…</p>
      </PageShell>
    );
  }

  if (result && result.status !== 'in_progress') {
    return (
      <PageShell>
        <SectionCard title="Exam result">
          <div className="space-y-3 text-sm">
            <p>
              Score: <strong>{result.score}</strong> / {result.max_score} ({result.percent}%)
            </p>
            <StatusChip
              label={result.passed ? 'Passed' : 'Not passed'}
              severity={result.passed ? 'info' : 'critical'}
            />
            {result.questions?.some((q) => q.correct_option_ids) ? (
              <div className="mt-4 space-y-3">
                <h3 className="font-semibold">Answer review</h3>
                {result.questions.map((q, i) => (
                  <div key={q.question_id} className="border border-border rounded-md p-3">
                    <p className="font-medium">
                      {i + 1}. {q.stem}{' '}
                      <StatusChip
                        label={q.is_correct ? 'Correct' : 'Incorrect'}
                        severity={q.is_correct ? 'info' : 'critical'}
                      />
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="flex gap-2 pt-2">
              <PrimaryButton type="button" onClick={() => navigate(`${MY_LEARNING}/${courseId}`)}>
                Back to course
              </PrimaryButton>
            </div>
          </div>
        </SectionCard>
      </PageShell>
    );
  }

  const mm = String(Math.floor(remainingSec / 60)).padStart(2, '0');
  const ss = String(remainingSec % 60).padStart(2, '0');

  return (
    <PageShell>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <Link to={`${MY_LEARNING}/${courseId}`} className="text-xs text-accent hover:underline">
            ← Course
          </Link>
          <h1 className="type-page-title text-ink mt-1">Exam · Attempt #{attempt?.attempt_number}</h1>
        </div>
        <div className={`text-lg font-semibold tabular-nums ${remainingSec < 60 ? 'text-critical' : 'text-ink'}`}>
          {mm}:{ss}
        </div>
      </div>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
        <SectionCard title="Navigator">
          <div className="flex flex-wrap gap-1">
            {questions.map((q, i) => {
              const answered = (answers[q.question_id] || []).length > 0;
              return (
                <button
                  key={q.question_id}
                  type="button"
                  onClick={() => setActiveIdx(i)}
                  className={`w-8 h-8 rounded text-xs border ${
                    i === activeIdx
                      ? 'bg-accent text-white border-accent'
                      : answered
                        ? 'bg-accent-soft border-accent-border'
                        : 'border-border'
                  }`}
                >
                  {i + 1}
                </button>
              );
            })}
          </div>
        </SectionCard>

        <SectionCard
          title={current ? `Question ${activeIdx + 1} of ${questions.length}` : 'Question'}
          right={
            <div className="flex gap-2">
              <SecondaryButton type="button" disabled={activeIdx <= 0} onClick={() => setActiveIdx((i) => i - 1)}>
                Prev
              </SecondaryButton>
              <SecondaryButton
                type="button"
                disabled={activeIdx >= questions.length - 1}
                onClick={() => setActiveIdx((i) => i + 1)}
              >
                Next
              </SecondaryButton>
              <PrimaryButton type="button" disabled={submitting} onClick={() => submit(false)}>
                {submitting ? 'Submitting…' : 'Submit'}
              </PrimaryButton>
            </div>
          }
        >
          {!current ? (
            <p className="text-sm text-ink-secondary">No questions.</p>
          ) : (
            <div className="space-y-3">
              <p className="text-sm font-medium text-ink">{current.stem}</p>
              <ul className="space-y-2">
                {(current.options || []).map((opt) => {
                  const selected = (answers[current.question_id] || []).includes(opt.id);
                  const multi = current.question_type === 'mcq_multiple';
                  return (
                    <li key={opt.id}>
                      <label className="flex items-start gap-2 text-sm border border-border rounded-md px-3 py-2 cursor-pointer hover:bg-surface-sunken">
                        <input
                          type={multi ? 'checkbox' : 'radio'}
                          name={current.question_id}
                          checked={selected}
                          onChange={() => toggleOption(current, opt.id)}
                        />
                        <span>{opt.text}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </SectionCard>
      </div>
    </PageShell>
  );
}
