/** Question builder for survey templates (stored in survey_templates.questions jsonb). */
import React, { useRef, useState } from "react";
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from "lucide-react";
import { TinyInput, TinySelect, SecondaryButton } from "../../../components/erpUi";
import {
  RATING_MAX,
  RATING_MIN,
  SURVEY_QUESTION_TYPES,
  isChoiceQuestion,
  isMultiAnswerQuestion,
  newQuestionId,
} from "../../../../shared/surveyModel.mjs";

export function blankQuestion(type = "rating") {
  return {
    id: newQuestionId(),
    type,
    label: "",
    required: true,
    options: isChoiceQuestion(type) ? ["", ""] : undefined,
  };
}

function typeHint(type) {
  if (type === "rating") return `Employee picks ${RATING_MIN}–${RATING_MAX}.`;
  if (type === "long_text") return "Multi-line answer.";
  if (isMultiAnswerQuestion(type)) {
    return "Respondents add multiple answers as separate points (stored as a list).";
  }
  return "One-line answer.";
}

function InsertGap({ onInsert }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="group relative flex items-center justify-center py-0.5">
      <div className="absolute inset-x-9 top-1/2 h-px bg-border opacity-0 transition-opacity group-hover:opacity-100" />
      {open ? (
        <div className="relative z-10 flex flex-wrap items-center justify-center gap-1.5 rounded-card border border-border bg-surface px-2 py-1.5 shadow-sm">
          {SURVEY_QUESTION_TYPES.map((t) => (
            <button
              key={t.value}
              type="button"
              className="rounded px-2 py-1 text-xs font-semibold text-accent hover:bg-surface-sunken"
              onClick={() => {
                onInsert(t.value);
                setOpen(false);
              }}
            >
              {t.label}
            </button>
          ))}
          <button
            type="button"
            className="rounded px-2 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-sunken"
            onClick={() => setOpen(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="relative z-10 flex items-center gap-1 rounded-full border border-dashed border-border bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-ink-secondary opacity-60 transition-opacity hover:border-accent hover:text-accent hover:opacity-100 group-hover:opacity-100 focus:opacity-100"
          onClick={() => setOpen(true)}
          aria-label="Insert question here"
        >
          <Plus className="h-3 w-3" /> Insert
        </button>
      )}
    </div>
  );
}

function QuestionCard({
  question,
  index,
  total,
  error,
  onChange,
  onMove,
  onRemove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  isDragging,
  isDropTarget,
}) {
  const set = (patch) => onChange({ ...question, ...patch });
  const choice = isChoiceQuestion(question.type);
  const options = question.options || [];

  const changeType = (type) => {
    if (isChoiceQuestion(type)) set({ type, options: options.length ? options : ["", ""] });
    else set({ type, options: undefined });
  };

  return (
    <div
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={`rounded-card border bg-surface p-3.5 space-y-3 transition-shadow ${
        error ? "border-critical-border" : isDropTarget ? "border-accent ring-1 ring-accent/30" : "border-border"
      } ${isDragging ? "opacity-50" : ""}`}
    >
      <div className="flex flex-wrap items-start gap-2.5">
        <button
          type="button"
          className="mt-2.5 cursor-grab touch-none p-0.5 text-ink-muted hover:text-ink-strong active:cursor-grabbing"
          aria-label={`Drag question ${index + 1}`}
          title="Drag to reorder"
          draggable
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <span className="mt-2.5 w-7 shrink-0 text-sm font-semibold text-ink-strong">Q{index + 1}</span>
        <TinyInput
          type="text"
          value={question.label}
          onChange={(e) => set({ label: e.target.value })}
          placeholder="Question text"
          className="min-w-[240px] flex-1 h-10 text-sm font-medium text-ink-strong placeholder:text-ink-muted"
          aria-label={`Question ${index + 1} text`}
        />
        <TinySelect
          value={question.type}
          onChange={(e) => changeType(e.target.value)}
          aria-label="Question type"
          className="h-10 text-sm font-medium text-ink-strong"
        >
          {SURVEY_QUESTION_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </TinySelect>
        <label className="flex h-10 items-center gap-2 text-sm font-medium text-ink-strong">
          <input type="checkbox" checked={question.required} onChange={(e) => set({ required: e.target.checked })} />
          Required
        </label>
        <div className="flex h-10 items-center gap-1">
          <button
            type="button"
            className="p-1.5 text-ink-secondary hover:text-ink-strong disabled:opacity-30"
            onClick={() => onMove(-1)}
            disabled={index === 0}
            aria-label="Move up"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="p-1.5 text-ink-secondary hover:text-ink-strong disabled:opacity-30"
            onClick={() => onMove(1)}
            disabled={index === total - 1}
            aria-label="Move down"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
          <button type="button" className="p-1.5 text-critical hover:opacity-80" onClick={onRemove} aria-label="Remove question">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {choice ? (
        <div className="ml-9 space-y-2">
          {options.map((opt, i) => (
            <div key={i} className="flex items-center gap-2.5">
              <span className="text-sm text-ink-secondary">{question.type === "single_choice" ? "○" : "☐"}</span>
              <TinyInput
                type="text"
                value={opt}
                onChange={(e) => set({ options: options.map((o, j) => (j === i ? e.target.value : o)) })}
                placeholder={`Option ${i + 1}`}
                className="w-72 h-10 text-sm font-medium text-ink-strong placeholder:text-ink-muted"
                aria-label={`Option ${i + 1}`}
              />
              <button
                type="button"
                className="text-ink-secondary hover:text-critical disabled:opacity-30"
                onClick={() => set({ options: options.filter((_, j) => j !== i) })}
                disabled={options.length <= 2}
                aria-label="Remove option"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="text-sm font-semibold text-accent hover:underline"
            onClick={() => set({ options: [...options, ""] })}
          >
            + Add option
          </button>
        </div>
      ) : (
        <p className="ml-9 text-xs leading-snug text-ink-secondary">{typeHint(question.type)}</p>
      )}
      {error ? <p className="ml-9 text-xs font-medium text-critical">{error}</p> : null}
    </div>
  );
}

export default function SurveyQuestionBuilder({ questions, onChange, errors = {} }) {
  const dragFrom = useRef(null);
  const [draggingIndex, setDraggingIndex] = useState(null);
  const [dropIndex, setDropIndex] = useState(null);

  const update = (i, q) => onChange(questions.map((row, j) => (j === i ? q : row)));

  const move = (i, delta) => {
    const to = i + delta;
    if (to < 0 || to >= questions.length) return;
    moveTo(i, to);
  };

  const moveTo = (from, to) => {
    if (from === to || from < 0 || to < 0 || from >= questions.length || to >= questions.length) return;
    const next = [...questions];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    onChange(next);
  };

  const insertAt = (index, type) => {
    const next = [...questions];
    next.splice(index, 0, blankQuestion(type));
    onChange(next);
  };

  const onCardDragStart = (e, index) => {
    dragFrom.current = index;
    setDraggingIndex(index);
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", String(index));
    } catch {
      /* some browsers restrict setData outside dragstart handlers — ignore */
    }
  };

  const onCardDragOver = (e, index) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragFrom.current == null || dragFrom.current === index) {
      setDropIndex(null);
      return;
    }
    setDropIndex(index);
  };

  const onCardDrop = (e, index) => {
    e.preventDefault();
    const from = dragFrom.current;
    dragFrom.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
    if (from == null || from === index) return;
    moveTo(from, index);
  };

  const onCardDragEnd = () => {
    dragFrom.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
  };

  return (
    <div className="space-y-1">
      {questions.length > 0 ? <InsertGap onInsert={(type) => insertAt(0, type)} /> : null}
      {questions.map((q, i) => (
        <React.Fragment key={q.id}>
          <QuestionCard
            question={q}
            index={i}
            total={questions.length}
            error={errors[`question_${i}`]}
            onChange={(next) => update(i, next)}
            onMove={(delta) => move(i, delta)}
            onRemove={() => onChange(questions.filter((_, j) => j !== i))}
            isDragging={draggingIndex === i}
            isDropTarget={dropIndex === i}
            onDragStart={(e) => onCardDragStart(e, i)}
            onDragOver={(e) => onCardDragOver(e, i)}
            onDrop={(e) => onCardDrop(e, i)}
            onDragEnd={onCardDragEnd}
          />
          <InsertGap onInsert={(type) => insertAt(i + 1, type)} />
        </React.Fragment>
      ))}
      {errors.questions ? <p className="text-xs font-medium text-critical">{errors.questions}</p> : null}
      <div className="flex flex-wrap gap-2 pt-1">
        {SURVEY_QUESTION_TYPES.map((t) => (
          <SecondaryButton key={t.value} onClick={() => onChange([...questions, blankQuestion(t.value)])}>
            <Plus className="w-3.5 h-3.5" /> {t.label}
          </SecondaryButton>
        ))}
      </div>
    </div>
  );
}
