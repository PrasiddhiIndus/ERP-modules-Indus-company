import { useSyncExternalStore } from 'react';

/**
 * Browser-saved courses for the Indus LMS demo.
 * Module lessons, questions, exam settings, progress, and certificates
 * live here so a full learn → test → certificate run works on this machine.
 */

const KEY = 'indus-lms-studio-v1';
export const DEMO_COURSE_ID = 'studio-demo-site-safety';

const listeners = new Set();
let memory = null;

function emit() {
  listeners.forEach((fn) => fn());
}

function storage() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function isStudioCourseId(id) {
  return String(id || '').startsWith('studio-');
}

function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function persist(next) {
  const store = storage();
  if (store) {
    try {
      store.setItem(KEY, JSON.stringify(next));
    } catch {
      throw new Error('This browser cannot store more lesson files. Remove a file and try again.');
    }
  }
  memory = next;
  emit();
}

function load() {
  const store = storage();
  const raw = store ? store.getItem(KEY) : null;
  if (!raw) {
    const initial = { courses: [buildDemoCourse()], progress: {} };
    if (store) {
      try {
        store.setItem(KEY, JSON.stringify(initial));
      } catch {
        /* demo still works in memory */
      }
    }
    return initial;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.courses)) throw new Error('bad');
    return { courses: parsed.courses, progress: parsed.progress || {} };
  } catch {
    return { courses: [buildDemoCourse()], progress: {} };
  }
}

export function getStudioSnapshot() {
  if (!memory) memory = load();
  return memory;
}

export function subscribeStudio(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const EMPTY_SNAP = { courses: [], progress: {} };

export function useStudioSnapshot() {
  return useSyncExternalStore(subscribeStudio, getStudioSnapshot, () => EMPTY_SNAP);
}

export function usableQuestions(list) {
  return (list || [])
    .map((q) => ({
      ...q,
      stem: String(q.stem || '').trim(),
      options: (q.options || []).filter((o) => String(o.text || '').trim()),
    }))
    .filter(
      (q) =>
        q.stem &&
        q.options.length >= 2 &&
        q.options.some((o) => (q.correct_option_ids || []).includes(o.id))
    );
}

export function lessonCount(course) {
  if (!course) return 0;
  if (course.modules?.length) {
    return course.modules.reduce((sum, mod) => sum + (mod.materials?.length || 0), 0);
  }
  return course.materials?.length || 0;
}

export function courseModules(course) {
  if (!course) return [];
  if (course.modules?.length) return course.modules;
  return [
    {
      id: 'course',
      title: course.title,
      description: course.description || '',
      materials: course.materials || [],
      questions: course.questions || [],
      courseLevel: true,
    },
  ];
}

export function moduleLessonPack(mod) {
  const materials = mod?.materials || [];
  const images = [];
  const texts = [];
  const pdfs = [];
  materials.forEach((file) => {
    const name = String(file?.name || '').toLowerCase();
    if (file?.type === 'image') images.push(file);
    else if (file?.type === 'text' || name.endsWith('.txt')) texts.push(file);
    else if (file?.type === 'pdf' || name.endsWith('.pdf')) pdfs.push(file);
  });
  return { images, texts, pdfs };
}

export function moduleLearnState(progress, moduleId) {
  return progress?.learnProgress?.[moduleId] || {};
}

export function isModuleLearnComplete(mod, progress) {
  const pack = moduleLessonPack(mod);
  const state = moduleLearnState(progress, mod?.id);
  if (pack.images.length && !state.imagesComplete) return false;
  if (pack.texts.length && !state.textsComplete) return false;
  if (pack.pdfs.length && !state.pdfComplete) return false;
  return true;
}

export function modulePhaseLabel(mod, progress) {
  const pack = moduleLessonPack(mod);
  const state = moduleLearnState(progress, mod?.id);
  if (pack.images.length && !state.imagesComplete) {
    const index = Math.min(Number(state.imageIndex) || 0, pack.images.length - 1);
    return `Lesson image ${index + 1} of ${pack.images.length}`;
  }
  if (pack.texts.length && !state.textsComplete) {
    const index = Math.min(Number(state.textIndex) || 0, pack.texts.length - 1);
    return `Notes ${index + 1} of ${pack.texts.length}`;
  }
  if (pack.pdfs.length && !state.pdfComplete) {
    const index = Math.min(Number(state.pdfIndex) || 0, pack.pdfs.length - 1);
    return `Lesson PDF ${index + 1} of ${pack.pdfs.length}`;
  }
  if (usableQuestions(mod?.questions).length && !progress?.quizSubmitted?.[mod.id]) return 'Module test';
  return 'Completed';
}

export function learningSteps(course) {
  if (!course) return [];
  const modules = courseModules(course);
  const steps = [];
  modules.forEach((mod, index) => {
    steps.push({
      key: `learn-${mod.id}`,
      kind: 'learn',
      module: mod,
      label: `${mod.title || `Module ${index + 1}`} · Lesson`,
    });
    if (usableQuestions(mod.questions).length) {
      steps.push({
        key: `quiz-${mod.id}`,
        kind: 'quiz',
        module: mod,
        label: `${mod.title || `Module ${index + 1}`} · Test`,
      });
    }
  });
  if (usableQuestions(course.exam?.questions).length) {
    steps.push({ key: 'exam', kind: 'exam', label: 'Certification exam' });
  }
  return steps;
}

function emptyQuestion() {
  return {
    id: uid(),
    stem: '',
    options: [
      { id: 'a', text: '' },
      { id: 'b', text: '' },
      { id: 'c', text: '' },
      { id: 'd', text: '' },
    ],
    correct_option_ids: ['a'],
  };
}

export function blankQuestion() {
  return emptyQuestion();
}

export function createStudioCourse(input) {
  const modules = (input.modules || [])
    .map((mod) => ({
      id: uid(),
      title: String(mod.title || '').trim(),
      description: String(mod.description || '').trim(),
      materials: [],
      questions: [],
    }))
    .filter((mod) => mod.title);
  const course = {
    id: `studio-${uid()}`,
    title: String(input.title || '').trim(),
    description: String(input.description || '').trim(),
    start_date: input.start_date || '',
    end_date: input.end_date || '',
    status: 'published',
    sample: false,
    modules,
    materials: [],
    questions: [],
    exam: {
      title: 'Certification exam',
      duration_minutes: 10,
      interval_seconds: 60,
      pass_percent: 70,
      lock_screen: true,
      questions: [],
    },
    created_at: new Date().toISOString(),
  };
  const snap = getStudioSnapshot();
  persist({ ...snap, courses: [course, ...snap.courses] });
  return course;
}

export function updateStudioCourse(id, updater) {
  const snap = getStudioSnapshot();
  const current = snap.courses.find((c) => c.id === id);
  if (!current) return;
  const nextCourse = updater(current);
  persist({
    ...snap,
    courses: snap.courses.map((c) => (c.id === id ? nextCourse : c)),
  });
}

export function deleteStudioCourse(id) {
  const snap = getStudioSnapshot();
  const progress = { ...snap.progress };
  delete progress[id];
  persist({
    ...snap,
    courses: snap.courses.filter((c) => c.id !== id),
    progress,
  });
}

export function restoreSampleCourse() {
  const snap = getStudioSnapshot();
  if (snap.courses.some((c) => c.id === DEMO_COURSE_ID)) return;
  persist({ ...snap, courses: [buildDemoCourse(), ...snap.courses] });
}

export function patchStudioProgress(courseId, patch) {
  const snap = getStudioSnapshot();
  const prev = snap.progress[courseId] || {};
  persist({
    ...snap,
    progress: {
      ...snap.progress,
      [courseId]: { ...prev, ...patch },
    },
  });
}

export function resetStudioProgress(courseId) {
  const snap = getStudioSnapshot();
  const progress = { ...snap.progress };
  delete progress[courseId];
  persist({ ...snap, progress });
}

export function emptyModule() {
  return { id: uid(), title: '', description: '', materials: [], questions: [] };
}

export function addModule(course) {
  const mod = { id: uid(), title: 'New module', description: '', materials: [], questions: [] };
  if (!course.modules?.length) {
    mod.materials = course.materials || [];
    mod.questions = course.questions || [];
    return { ...course, modules: [...(course.modules || []), mod], materials: [], questions: [] };
  }
  return { ...course, modules: [...course.modules, mod] };
}

export function removeModule(course, moduleId) {
  const mod = (course.modules || []).find((m) => m.id === moduleId);
  const modules = (course.modules || []).filter((m) => m.id !== moduleId);
  if (!modules.length && mod) {
    return {
      ...course,
      modules,
      materials: mod.materials || [],
      questions: mod.questions || [],
    };
  }
  return { ...course, modules };
}

function pdfEscape(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildLessonPdf(lines) {
  const content = lines
    .map((line, i) => `BT /F1 13 Tf 50 ${760 - i * 22} Td (${pdfEscape(line)}) Tj ET`)
    .join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((obj) => {
    offsets.push(body.length);
    body += obj;
  });
  const xrefAt = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n`;
  xref += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += xref;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  const b64 = typeof btoa === 'function' ? btoa(body) : Buffer.from(body, 'binary').toString('base64');
  return `data:application/pdf;base64,${b64}`;
}

function svgUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const PPE_SVG = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="880" height="420" viewBox="0 0 880 420">
  <rect width="880" height="420" rx="24" fill="#f0fdfa"/>
  <rect x="16" y="16" width="848" height="388" rx="18" fill="none" stroke="#0f766e" stroke-width="3"/>
  <text x="48" y="72" font-family="Georgia, serif" font-size="32" fill="#134e4a">Personal protective equipment</text>
  <text x="48" y="108" font-family="Arial, sans-serif" font-size="16" fill="#475569">Wear all four before you enter the work area.</text>
  <g font-family="Arial, sans-serif" font-size="15" fill="#134e4a">
    <rect x="48" y="150" width="180" height="180" rx="16" fill="#ccfbf1"/>
    <text x="138" y="230" text-anchor="middle" font-size="42">⛑</text>
    <text x="138" y="300" text-anchor="middle">Helmet</text>
    <rect x="252" y="150" width="180" height="180" rx="16" fill="#ccfbf1"/>
    <text x="342" y="230" text-anchor="middle" font-size="42">🦺</text>
    <text x="342" y="300" text-anchor="middle">Hi-vis vest</text>
    <rect x="456" y="150" width="180" height="180" rx="16" fill="#ccfbf1"/>
    <text x="546" y="230" text-anchor="middle" font-size="42">👢</text>
    <text x="546" y="300" text-anchor="middle">Safety shoes</text>
    <rect x="660" y="150" width="160" height="180" rx="16" fill="#ccfbf1"/>
    <text x="740" y="230" text-anchor="middle" font-size="42">🧤</text>
    <text x="740" y="300" text-anchor="middle">Gloves</text>
  </g>
</svg>`);

const FIRE_SVG = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="880" height="420" viewBox="0 0 880 420">
  <rect width="880" height="420" rx="24" fill="#fff7ed"/>
  <rect x="16" y="16" width="848" height="388" rx="18" fill="none" stroke="#c2410c" stroke-width="3"/>
  <text x="48" y="72" font-family="Georgia, serif" font-size="32" fill="#9a3412">Fire and emergency</text>
  <text x="48" y="110" font-family="Arial, sans-serif" font-size="16" fill="#475569">Alarm, leave, do not use the lift, gather outside.</text>
  <g font-family="Arial, sans-serif" font-size="16" fill="#7c2d12">
    <rect x="48" y="150" width="180" height="190" rx="16" fill="#ffedd5"/>
    <text x="138" y="230" text-anchor="middle" font-size="40">1</text>
    <text x="138" y="280" text-anchor="middle">Raise alarm</text>
    <rect x="252" y="150" width="180" height="190" rx="16" fill="#ffedd5"/>
    <text x="342" y="230" text-anchor="middle" font-size="40">2</text>
    <text x="342" y="280" text-anchor="middle">Leave now</text>
    <rect x="456" y="150" width="180" height="190" rx="16" fill="#ffedd5"/>
    <text x="546" y="230" text-anchor="middle" font-size="40">3</text>
    <text x="546" y="280" text-anchor="middle">No lifts</text>
    <rect x="660" y="150" width="160" height="190" rx="16" fill="#ffedd5"/>
    <text x="740" y="230" text-anchor="middle" font-size="40">4</text>
    <text x="740" y="280" text-anchor="middle">Assembly</text>
  </g>
</svg>`);

function q(id, stem, options, correctId) {
  return {
    id,
    stem,
    options: options.map(([oid, text]) => ({ id: oid, text })),
    correct_option_ids: [correctId],
  };
}

function buildDemoCourse() {
  return {
    id: DEMO_COURSE_ID,
    title: 'Site Safety Induction',
    description:
      'How to enter a work area safely, and what to do if there is a fire. Finish both modules, pass the certification exam, and download your certificate.',
    start_date: '2026-12-01',
    end_date: '2026-12-31',
    status: 'published',
    sample: true,
    modules: [
      {
        id: 'mod-ppe',
        title: 'Personal protective equipment',
        description: 'What you must wear before you step into the work area, and what to do if a piece of kit is damaged.',
        materials: [
          {
            id: 'ppe-img',
            name: 'PPE on site',
            type: 'image',
            dataUrl: PPE_SVG,
          },
          {
            id: 'ppe-pdf',
            name: 'PPE lesson sheet.pdf',
            type: 'pdf',
            dataUrl: buildLessonPdf([
              'Site Safety Induction',
              'Module: Personal protective equipment',
              '',
              'Before you enter a work area, wear:',
              '1. A safety helmet',
              '2. A high-visibility vest',
              '3. Safety shoes',
              '4. Gloves when you handle material',
              '',
              'A high-visibility vest is required on site.',
              'Report a damaged helmet and get a replacement.',
              'Do not keep using damaged PPE.',
            ]),
          },
        ],
        questions: [
          q(
            'ppe-q1',
            'Which item protects your head on site?',
            [
              ['a', 'Safety helmet'],
              ['b', 'Sunglasses'],
              ['c', 'Wool cap'],
              ['d', 'Earphones'],
            ],
            'a'
          ),
          q(
            'ppe-q2',
            'A high-visibility vest is required on site.',
            [
              ['a', 'True'],
              ['b', 'False'],
            ],
            'a'
          ),
        ],
      },
      {
        id: 'mod-fire',
        title: 'Fire and emergency',
        description: 'How to raise the alarm, leave the building, and where to wait until you are cleared to return.',
        materials: [
          {
            id: 'fire-img',
            name: 'Emergency steps',
            type: 'image',
            dataUrl: FIRE_SVG,
          },
          {
            id: 'fire-pdf',
            name: 'Emergency lesson sheet.pdf',
            type: 'pdf',
            dataUrl: buildLessonPdf([
              'Site Safety Induction',
              'Module: Fire and emergency',
              '',
              'If you see fire or smoke:',
              '1. Raise the alarm',
              '2. Leave by the nearest exit',
              '3. Do not use lifts',
              '4. Go to the assembly point',
              '',
              'Wait there until a supervisor clears you.',
              'The assembly point is the place you gather',
              'after evacuation.',
            ]),
          },
        ],
        questions: [
          q(
            'fire-q1',
            'What is the first action when you see fire?',
            [
              ['a', 'Raise the alarm and leave'],
              ['b', 'Keep working'],
              ['c', 'Hide under a desk'],
              ['d', 'Use the lift'],
            ],
            'a'
          ),
          q(
            'fire-q2',
            'Where do you gather after evacuation?',
            [
              ['a', 'Assembly point'],
              ['b', 'Canteen'],
              ['c', 'Roof'],
              ['d', 'Car park office'],
            ],
            'a'
          ),
        ],
      },
    ],
    materials: [],
    questions: [],
    exam: {
      title: 'Certification exam',
      duration_minutes: 5,
      interval_seconds: 45,
      pass_percent: 70,
      lock_screen: true,
      questions: [
        q(
          'ex-1',
          'When do you wear PPE?',
          [
            ['a', 'Before entering the work area'],
            ['b', 'Only after an accident'],
            ['c', 'Only if you are a visitor'],
            ['d', 'Never'],
          ],
          'a'
        ),
        q(
          'ex-2',
          'When the alarm sounds you should',
          [
            ['a', 'Go to the assembly point'],
            ['b', 'Finish the current task'],
            ['c', 'Use the lift'],
            ['d', 'Call a friend first'],
          ],
          'a'
        ),
        q(
          'ex-3',
          'You may remove your helmet inside an active work zone.',
          [
            ['a', 'True'],
            ['b', 'False'],
          ],
          'b'
        ),
        q(
          'ex-4',
          'A damaged helmet should be',
          [
            ['a', 'Reported and replaced'],
            ['b', 'Painted and reused'],
            ['c', 'Given to a visitor'],
            ['d', 'Left on the floor'],
          ],
          'a'
        ),
      ],
    },
    created_at: '2026-12-01T00:00:00.000Z',
  };
}

function loadCertificateLogo() {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL ? import.meta.env.BASE_URL : '/';
    img.src = `${base.endsWith('/') ? base : `${base}/`}indus-logo.png`;
  });
}

export async function downloadCertificatePng(info) {
  const canvas = document.createElement('canvas');
  canvas.width = 1600;
  canvas.height = 1130;
  const ctx = canvas.getContext('2d');
  const logo = await loadCertificateLogo();

  ctx.fillStyle = '#fffaf6';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#8f1016';
  ctx.lineWidth = 22;
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);
  ctx.strokeStyle = '#d4a017';
  ctx.lineWidth = 3;
  ctx.strokeRect(52, 52, canvas.width - 104, canvas.height - 104);

  if (logo) {
    ctx.save();
    ctx.globalAlpha = 0.08;
    const mark = 520;
    ctx.drawImage(logo, (canvas.width - mark) / 2, (canvas.height - mark) / 2 + 20, mark, mark);
    ctx.restore();
    const size = 148;
    ctx.drawImage(logo, (canvas.width - size) / 2, 78, size, size);
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#8f1016';
  ctx.font = '700 22px Georgia, serif';
  ctx.fillText('INDUS FIRE SAFETY PVT. LTD.', 800, 258);

  ctx.fillStyle = '#6b5a3e';
  ctx.font = '16px Georgia, serif';
  ctx.fillText('SINCE 1993   ·   LEARNING & CERTIFICATION', 800, 286);

  ctx.strokeStyle = '#d4a017';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(560, 308);
  ctx.lineTo(1040, 308);
  ctx.stroke();

  ctx.fillStyle = '#1f2933';
  ctx.font = '700 48px Georgia, serif';
  ctx.fillText('Certificate of Completion', 800, 372);

  ctx.fillStyle = '#6b7280';
  ctx.font = '20px Georgia, serif';
  ctx.fillText('THIS IS TO CERTIFY THAT', 800, 430);

  ctx.fillStyle = '#8f1016';
  ctx.font = 'italic 58px Georgia, serif';
  ctx.fillText(info.learnerName || 'Learner', 800, 510);

  ctx.fillStyle = '#374151';
  ctx.font = '22px Georgia, serif';
  ctx.fillText('has successfully qualified and completed', 800, 568);

  ctx.fillStyle = '#6b7280';
  ctx.font = '16px Georgia, serif';
  ctx.fillText('COURSE', 800, 612);

  ctx.fillStyle = '#1f7a3a';
  ctx.font = '700 40px Georgia, serif';
  wrapText(ctx, info.courseTitle || 'Course', 800, 662, 980, 48);

  ctx.fillStyle = '#4b5563';
  ctx.font = '20px Georgia, serif';
  ctx.fillText(`Issued on ${info.issuedLabel || ''}`, 800, 780);
  ctx.fillStyle = '#6b7280';
  ctx.font = '16px Georgia, serif';
  ctx.fillText('Indus Fire Safety Pvt. Ltd.  ·  Vadodara', 800, 980);

  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  const fileCourse = String(info.courseTitle || 'certificate').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '');
  a.download = `${fileCourse || 'certificate'}.png`;
  a.click();
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text).split(' ');
  let line = '';
  let yy = y;
  words.forEach((word) => {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth) {
      ctx.fillText(line, x, yy);
      line = word;
      yy += lineHeight;
    } else {
      line = test;
    }
  });
  if (line) ctx.fillText(line, x, yy);
}
