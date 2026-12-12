import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import {
  FormField,
  InlineAlert,
  PrimaryButton,
  SecondaryButton,
  SectionCard,
  TinyInput,
} from '../../components/erpUi';
import { useAuth } from '../../contexts/AuthContext';
import { canOpenLmsAdmin, LMS_BASE, MY_LEARNING } from './lmsAccess';
import {
  addModule,
  blankQuestion,
  removeModule,
  updateStudioCourse,
  useStudioSnapshot,
} from './lmsStudioStore';

const MAX_FILE_BYTES = 2_500_000;

async function readMaterial(file) {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`${file.name} is over 2.5 MB. Use a smaller file for this demo.`);
  }
  const lower = file.name.toLowerCase();
  const type = file.type.startsWith('image/')
    ? 'image'
    : file.type === 'application/pdf' || lower.endsWith('.pdf')
      ? 'pdf'
      : file.type.startsWith('text/') || lower.endsWith('.txt')
        ? 'text'
        : '';
  if (!type) throw new Error('Upload a PDF, an image, or a text file.');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read that file.'));
    if (type === 'text') reader.readAsText(file);
    else reader.readAsDataURL(file);
  });
  return {
    id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `file-${Date.now()}`,
    name: file.name,
    type,
    dataUrl,
    text: type === 'text' ? dataUrl : undefined,
  };
}

export default function CourseStudioPage() {
  const { courseId } = useParams();
  const { userProfile } = useAuth();
  const snap = useStudioSnapshot();
  const course = snap.courses.find((c) => c.id === courseId);
  const [error, setError] = useState('');

  if (!canOpenLmsAdmin(userProfile)) return <Navigate to={MY_LEARNING} replace />;
  if (!course) {
    return (
      <InlineAlert tone="error">
        This course is not on this browser. <Link to={LMS_BASE}>Back to courses</Link>
      </InlineAlert>
    );
  }

  const save = (updater) => {
    setError('');
    try {
      updateStudioCourse(course.id, updater);
    } catch (err) {
      setError(err.message || 'Could not save.');
    }
  };

  const onFiles = async (fileList, apply) => {
    setError('');
    try {
      const files = await Promise.all([...fileList].map(readMaterial));
      save(apply(files));
    } catch (err) {
      setError(err.message || 'Upload failed.');
    }
  };

  const hasModules = course.modules?.length > 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to={LMS_BASE} className="text-xs text-accent hover:underline">
            ← All courses
          </Link>
          <h2 className="text-lg font-semibold text-ink mt-1">{course.title}</h2>
          <p className="text-xs text-ink-muted mt-1">
            {course.sample ? 'Sample course. ' : ''}
            Upload a lesson file for each module, add the questions for that topic, then set the certification exam.
          </p>
        </div>
        <Link
          to={`${MY_LEARNING}/${course.id}`}
          className="inline-flex h-9 items-center rounded-md bg-accent px-3 text-xs font-medium text-white"
        >
          Open learning
        </Link>
      </div>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <SectionCard title="Course">
        <div className="grid gap-3 md:grid-cols-2">
          <FormField label="Course name">
            <TinyInput value={course.title} onChange={(e) => save((c) => ({ ...c, title: e.target.value }))} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Starting date">
              <TinyInput
                type="date"
                value={course.start_date || ''}
                onChange={(e) => save((c) => ({ ...c, start_date: e.target.value }))}
              />
            </FormField>
            <FormField label="End date">
              <TinyInput
                type="date"
                value={course.end_date || ''}
                onChange={(e) => save((c) => ({ ...c, end_date: e.target.value }))}
              />
            </FormField>
          </div>
          <div className="md:col-span-2">
            <FormField label="Description">
              <textarea
                className="w-full min-h-[80px] rounded-md border border-border bg-surface px-3 py-2 text-sm"
                value={course.description || ''}
                onChange={(e) => save((c) => ({ ...c, description: e.target.value }))}
              />
            </FormField>
          </div>
        </div>
      </SectionCard>

      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">Modules</h3>
        <PrimaryButton type="button" onClick={() => save((c) => addModule(c))}>
          Add module
        </PrimaryButton>
      </div>

      {hasModules ? (
        course.modules.map((mod, index) => (
          <SectionCard
            key={mod.id}
            title={mod.title || `Module ${index + 1}`}
            right={
              <SecondaryButton type="button" onClick={() => save((c) => removeModule(c, mod.id))}>
                Remove module
              </SecondaryButton>
            }
          >
            <ModuleEditor
              module={mod}
              onChange={(patch) =>
                save((c) => ({
                  ...c,
                  modules: c.modules.map((m) => (m.id === mod.id ? { ...m, ...patch } : m)),
                }))
              }
              onFiles={(fileList) =>
                onFiles(fileList, (files) => (c) => ({
                  ...c,
                  modules: c.modules.map((m) =>
                    m.id === mod.id ? { ...m, materials: [...(m.materials || []), ...files] } : m
                  ),
                }))
              }
              onRemoveMaterial={(materialId) =>
                save((c) => ({
                  ...c,
                  modules: c.modules.map((m) =>
                    m.id === mod.id
                      ? { ...m, materials: (m.materials || []).filter((f) => f.id !== materialId) }
                      : m
                  ),
                }))
              }
            />
          </SectionCard>
        ))
      ) : (
        <SectionCard title="Lessons on this course">
          <p className="text-xs text-ink-muted mb-3">
            No modules yet. Files and questions sit on the course itself. Add a module when the course has separate topics.
          </p>
          <MaterialUploader
            materials={course.materials || []}
            onFiles={(fileList) =>
              onFiles(fileList, (files) => (c) => ({ ...c, materials: [...(c.materials || []), ...files] }))
            }
            onRemove={(materialId) =>
              save((c) => ({ ...c, materials: (c.materials || []).filter((f) => f.id !== materialId) }))
            }
          />
          <div className="mt-4">
            <QuestionsEditor
              questions={course.questions || []}
              onChange={(questions) => save((c) => ({ ...c, questions }))}
            />
          </div>
        </SectionCard>
      )}

      <SectionCard title="Certification exam">
        <p className="text-xs text-ink-muted mb-3">
          Learners sit this only after every module. Duration is the full exam. Time per question moves them on when that
          interval ends. Screen lock keeps the exam in the window and records it if they leave.
        </p>
        <div className="grid gap-3 md:grid-cols-4">
          <FormField label="Duration (minutes)">
            <TinyInput
              type="number"
              min="1"
              value={course.exam?.duration_minutes ?? 10}
              onChange={(e) =>
                save((c) => ({
                  ...c,
                  exam: { ...c.exam, duration_minutes: Math.max(1, Number(e.target.value) || 1) },
                }))
              }
            />
          </FormField>
          <FormField label="Time per question (seconds)">
            <TinyInput
              type="number"
              min="0"
              value={course.exam?.interval_seconds ?? 60}
              onChange={(e) =>
                save((c) => ({
                  ...c,
                  exam: { ...c.exam, interval_seconds: Math.max(0, Number(e.target.value) || 0) },
                }))
              }
            />
          </FormField>
          <FormField label="Pass mark (%)">
            <TinyInput
              type="number"
              min="1"
              max="100"
              value={course.exam?.pass_percent ?? 70}
              onChange={(e) =>
                save((c) => ({
                  ...c,
                  exam: { ...c.exam, pass_percent: Math.min(100, Math.max(1, Number(e.target.value) || 1)) },
                }))
              }
            />
          </FormField>
          <FormField label="Screen lock">
            <label className="flex items-center gap-2 h-9 text-sm text-ink">
              <input
                type="checkbox"
                checked={course.exam?.lock_screen !== false}
                onChange={(e) => save((c) => ({ ...c, exam: { ...c.exam, lock_screen: e.target.checked } }))}
              />
              Lock the exam window
            </label>
          </FormField>
        </div>
        <div className="mt-4">
          <QuestionsEditor
            questions={course.exam?.questions || []}
            onChange={(questions) => save((c) => ({ ...c, exam: { ...c.exam, questions } }))}
          />
        </div>
      </SectionCard>
    </div>
  );
}

function ModuleEditor({ module, onChange, onFiles, onRemoveMaterial }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <FormField label="Module subtitle">
          <TinyInput value={module.title} onChange={(e) => onChange({ title: e.target.value })} />
        </FormField>
        <FormField label="What this topic teaches">
          <TinyInput value={module.description} onChange={(e) => onChange({ description: e.target.value })} />
        </FormField>
      </div>
      <MaterialUploader materials={module.materials || []} onFiles={onFiles} onRemove={onRemoveMaterial} />
      <QuestionsEditor questions={module.questions || []} onChange={(questions) => onChange({ questions })} />
    </div>
  );
}

function MaterialUploader({ materials, onFiles, onRemove }) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <p className="text-sm font-medium text-ink">Lesson files</p>
        <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-border bg-surface px-3 text-xs font-medium text-ink-secondary hover:bg-surface-sunken">
          Upload PDF, image, or text
          <input
            type="file"
            accept="application/pdf,image/*,.txt,text/plain"
            multiple
            className="hidden"
            onChange={(e) => {
              const list = e.target.files;
              if (list?.length) onFiles(list);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      {materials.length === 0 ? (
        <p className="text-xs text-ink-muted">No files yet. Learners read these before the questions.</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {materials.map((file) => (
            <li key={file.id} className="flex items-center gap-2 rounded-md border border-border p-2">
              {file.type === 'image' ? (
                <img src={file.dataUrl} alt="" className="h-14 w-20 rounded object-cover border border-border" />
              ) : (
                <span className="inline-flex h-14 w-20 items-center justify-center rounded bg-surface-sunken text-[10px] font-semibold text-ink-secondary">
                  {file.type === 'text' ? 'TEXT' : 'PDF'}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-xs text-ink">{file.name}</span>
              <SecondaryButton type="button" onClick={() => onRemove(file.id)}>
                Delete
              </SecondaryButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function QuestionsEditor({ questions, onChange }) {
  const update = (id, patch) => onChange(questions.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink">Questions and answers</p>
        <SecondaryButton type="button" onClick={() => onChange([...(questions || []), blankQuestion()])}>
          Add question
        </SecondaryButton>
      </div>
      {(questions || []).length === 0 ? (
        <p className="text-xs text-ink-muted">Add a question and mark the correct option. Learners see that answer if they choose wrong.</p>
      ) : null}
      {(questions || []).map((q, index) => (
        <div key={q.id} className="rounded-md border border-border p-3 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <FormField label={`Question ${index + 1}`}>
              <TinyInput value={q.stem} onChange={(e) => update(q.id, { stem: e.target.value })} placeholder="Ask something from this topic" />
            </FormField>
            <SecondaryButton type="button" onClick={() => onChange(questions.filter((item) => item.id !== q.id))}>
              Delete
            </SecondaryButton>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {(q.options || []).map((opt) => {
              const correct = (q.correct_option_ids || [])[0] === opt.id;
              return (
                <label key={opt.id} className="flex items-center gap-2 text-xs text-ink-secondary">
                  <input
                    type="radio"
                    name={`correct-${q.id}`}
                    checked={correct}
                    onChange={() => update(q.id, { correct_option_ids: [opt.id] })}
                  />
                  <TinyInput
                    value={opt.text}
                    placeholder={`Option ${opt.id.toUpperCase()}`}
                    onChange={(e) =>
                      update(q.id, {
                        options: q.options.map((o) => (o.id === opt.id ? { ...o, text: e.target.value } : o)),
                      })
                    }
                  />
                  {correct ? <span className="text-accent shrink-0">Correct</span> : null}
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
